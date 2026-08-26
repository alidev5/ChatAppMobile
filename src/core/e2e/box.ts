import nacl from 'tweetnacl';
import { decodeKey, fromB64, type E2eKey, type StoredE2e, b64 } from './keys';

export type E2eBox = { n: string; b: string };
export type E2ePayload = {
  v: 1;
  senderPublicKey: string;
  forSender: E2eBox;
  forRecipient: E2eBox;
};

export type PlainPayload = {
  text: string | null;
  mediaUrl?: string | null;
  fileKey?: string | null;
};

function encodeUtf8(text: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text);
  }
  const out: number[] = [];
  for (let i = 0; i < text.length; i += 1) {
    let c = text.charCodeAt(i);
    if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length) {
      const lo = text.charCodeAt(i + 1);
      if (lo >= 0xdc00 && lo <= 0xdfff) {
        c = 0x10000 + ((c & 0x3ff) << 10) + (lo & 0x3ff);
        i += 1;
      }
    }
    if (c < 0x80) out.push(c);
    else if (c < 0x800) out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f));
    else if (c < 0x10000) {
      out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f));
    } else {
      out.push(
        0xf0 | (c >> 18),
        0x80 | ((c >> 12) & 0x3f),
        0x80 | ((c >> 6) & 0x3f),
        0x80 | (c & 0x3f)
      );
    }
  }
  return new Uint8Array(out);
}

function decodeUtf8(bytes: Uint8Array): string {
  if (typeof TextDecoder !== 'undefined') {
    return new TextDecoder('utf-8').decode(bytes);
  }
  let out = '';
  for (let i = 0; i < bytes.length; ) {
    const c = bytes[i];
    if (c < 0x80) {
      out += String.fromCharCode(c);
      i += 1;
    } else if (c < 0xe0 && i + 1 < bytes.length) {
      out += String.fromCharCode(((c & 0x1f) << 6) | (bytes[i + 1] & 0x3f));
      i += 2;
    } else if (c < 0xf0 && i + 2 < bytes.length) {
      out += String.fromCharCode(
        ((c & 0x0f) << 12) | ((bytes[i + 1] & 0x3f) << 6) | (bytes[i + 2] & 0x3f)
      );
      i += 3;
    } else if (i + 3 < bytes.length) {
      const cp =
        ((c & 0x07) << 18) |
        ((bytes[i + 1] & 0x3f) << 12) |
        ((bytes[i + 2] & 0x3f) << 6) |
        (bytes[i + 3] & 0x3f);
      const u = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (u >> 10), 0xdc00 + (u & 0x3ff));
      i += 4;
    } else {
      i += 1;
    }
  }
  return out;
}

function decodeLatin1(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

function asPlain(value: unknown): PlainPayload | null {
  if (!value || typeof value !== 'object') return null;
  const p = value as Record<string, unknown>;
  if (!('text' in p) && !('mediaUrl' in p) && !('fileKey' in p)) return null;
  let text: string | null = null;
  if (typeof p.text === 'string') text = unwrapStoredText(p.text);
  else if (p.text == null) text = null;
  else if (typeof p.text === 'object') {
    const nested = asPlain(p.text);
    text = nested ? nested.text : null;
  }
  return {
    text,
    mediaUrl: typeof p.mediaUrl === 'string' ? p.mediaUrl : p.mediaUrl === null ? null : undefined,
    fileKey: typeof p.fileKey === 'string' ? p.fileKey : null,
  };
}

function parsePlainJson(raw: string): PlainPayload | null {
  const attempts = [raw, raw.replace(/[\u0000-\u001F]/g, '')];
  for (const s of attempts) {
    try {
      const plain = asPlain(JSON.parse(s));
      if (plain) return plain;
    } catch {
      // next
    }
  }
  return null;
}

/** If a bubble stored the inner E2E JSON by mistake, show the text field instead. */
export function unwrapStoredText(value: string | null | undefined): string | null {
  if (value == null) return null;
  const trimmed = value.trim();
  if (!trimmed.startsWith('{') || !trimmed.includes('"text"') || !trimmed.includes('"mediaUrl"')) {
    return value;
  }
  const plain = parsePlainJson(trimmed);
  return plain?.text != null ? plain.text : value;
}

function seal(plain: Uint8Array, theirPk: Uint8Array, mySk: Uint8Array): E2eBox {
  const nonce = nacl.randomBytes(nacl.box.nonceLength);
  return { n: b64(nonce), b: b64(nacl.box(plain, nonce, theirPk, mySk)) };
}

function openBox(box: E2eBox, theirPk: Uint8Array, mySk: Uint8Array): Uint8Array | null {
  try {
    return nacl.box.open(fromB64(box.b), fromB64(box.n), theirPk, mySk);
  } catch {
    return null;
  }
}

export function encryptForChat(
  plain: PlainPayload,
  my: E2eKey,
  theirPublicKey: string
): E2ePayload {
  const msg = encodeUtf8(JSON.stringify(plain));
  const mySk = decodeKey(my.secretKey);
  return {
    v: 1,
    senderPublicKey: my.publicKey,
    forSender: seal(msg, decodeKey(my.publicKey), mySk),
    forRecipient: seal(msg, decodeKey(theirPublicKey), mySk),
  };
}

export function decryptForChat(
  payload: E2ePayload | null | undefined,
  store: StoredE2e,
  viewerIsSender: boolean
): PlainPayload | null {
  if (!payload || payload.v !== 1) return null;
  const box = viewerIsSender ? payload.forSender : payload.forRecipient;
  if (!box) return null;
  const peerPk = decodeKey(payload.senderPublicKey);
  const keys = [store.current, ...store.previous];
  for (const key of keys) {
    const opened = openBox(box, peerPk, decodeKey(key.secretKey));
    if (!opened) continue;
    const utf8 = decodeUtf8(opened);
    const latin1 = decodeLatin1(opened);
    const plain = parsePlainJson(utf8) || parsePlainJson(latin1);
    if (plain) return plain;
    return { text: unwrapStoredText(utf8), mediaUrl: null, fileKey: null };
  }
  return null;
}

export function isE2ePayload(value: unknown): value is E2ePayload {
  const v = value as E2ePayload | null;
  return !!(v && v.v === 1 && v.senderPublicKey && v.forSender && v.forRecipient);
}
