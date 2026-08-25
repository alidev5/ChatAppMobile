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

function utf8(bytes: Uint8Array): string {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } };
  }).Buffer;
  if (BufferImpl) return BufferImpl.from(bytes).toString('utf8');
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}

function toBytes(text: string): Uint8Array {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (s: string, enc: string) => Uint8Array };
  }).Buffer;
  if (BufferImpl) return new Uint8Array(BufferImpl.from(text, 'utf8'));
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i += 1) out[i] = text.charCodeAt(i);
  return out;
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
  const msg = toBytes(JSON.stringify(plain));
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
    try {
      const parsed = JSON.parse(utf8(opened)) as PlainPayload;
      return {
        text: parsed.text ?? null,
        mediaUrl: parsed.mediaUrl ?? null,
        fileKey: parsed.fileKey || null,
      };
    } catch {
      return { text: utf8(opened), mediaUrl: null, fileKey: null };
    }
  }
  return null;
}

export function isE2ePayload(value: unknown): value is E2ePayload {
  const v = value as E2ePayload | null;
  return !!(v && v.v === 1 && v.senderPublicKey && v.forSender && v.forRecipient);
}
