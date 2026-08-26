// eslint-disable-next-line @typescript-eslint/no-require-imports
const naclMod = require('tweetnacl');
const nacl: typeof import('tweetnacl') = naclMod.secretbox ? naclMod : naclMod.default;
import * as Keychain from 'react-native-keychain';

const DEK_SERVICE = 'chatapp.localdek';

type DekMap = Record<string, string>;

function fillRandom(bytes: Uint8Array) {
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (b: Uint8Array) => Uint8Array } })
    .crypto;
  if (cryptoObj?.getRandomValues) {
    cryptoObj.getRandomValues(bytes);
    return;
  }
  let seed = Date.now() ^ Math.floor(Math.random() * 0xffffffff);
  for (let i = 0; i < bytes.length; i += 1) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    bytes[i] = (seed >>> ((i & 3) * 8)) & 0xff;
  }
}

nacl.setPRNG((x: Uint8Array, n: number) => {
  const v = new Uint8Array(n);
  fillRandom(v);
  for (let i = 0; i < n; i += 1) x[i] = v[i];
});

function bytesToB64(bytes: Uint8Array): string {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } };
  }).Buffer;
  if (BufferImpl) return BufferImpl.from(bytes).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return (globalThis as unknown as { btoa: (s: string) => string }).btoa(binary);
}

function b64ToBytes(b64: string): Uint8Array {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (s: string, enc: string) => Uint8Array };
  }).Buffer;
  if (BufferImpl) {
    const buf = BufferImpl.from(b64, 'base64');
    return buf instanceof Uint8Array ? new Uint8Array(buf) : new Uint8Array(buf as unknown as ArrayBuffer);
  }
  const binary = (globalThis as unknown as { atob: (s: string) => string }).atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

function utf8ToBytes(text: string): Uint8Array {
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

function bytesToUtf8(bytes: Uint8Array): string {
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

async function readDekMap(): Promise<DekMap> {
  const creds = await Keychain.getGenericPassword({ service: DEK_SERVICE });
  if (!creds || !creds.password) return {};
  try {
    const parsed = JSON.parse(creds.password) as DekMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeDekMap(map: DekMap): Promise<void> {
  await Keychain.setGenericPassword('local-deks', JSON.stringify(map), { service: DEK_SERVICE });
}

export async function rotateDek(userId: string): Promise<void> {
  const map = await readDekMap();
  const key = nacl.randomBytes(nacl.secretbox.keyLength);
  map[userId] = bytesToB64(key);
  await writeDekMap(map);
}

export async function deleteDek(userId: string): Promise<void> {
  const map = await readDekMap();
  if (!(userId in map)) return;
  delete map[userId];
  await writeDekMap(map);
}

async function getDek(userId: string): Promise<Uint8Array> {
  const map = await readDekMap();
  const existing = map[userId];
  if (existing) {
    const key = b64ToBytes(existing);
    if (key.length === nacl.secretbox.keyLength) return key;
  }
  const key = nacl.randomBytes(nacl.secretbox.keyLength);
  map[userId] = bytesToB64(key);
  await writeDekMap(map);
  return key;
}

export async function encryptJson(userId: string, value: unknown): Promise<string> {
  const key = await getDek(userId);
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const boxed = nacl.secretbox(utf8ToBytes(JSON.stringify(value)), nonce, key);
  const packed = new Uint8Array(nonce.length + boxed.length);
  packed.set(nonce, 0);
  packed.set(boxed, nonce.length);
  return `enc1:${bytesToB64(packed)}`;
}

export async function decryptJson<T>(userId: string, blob: string): Promise<T | null> {
  try {
    const raw = blob.startsWith('enc1:') ? blob.slice(5) : blob;
    const key = await getDek(userId);
    const packed = b64ToBytes(raw);
    if (packed.length <= nacl.secretbox.nonceLength) return null;
    const opened = nacl.secretbox.open(
      packed.subarray(nacl.secretbox.nonceLength),
      packed.subarray(0, nacl.secretbox.nonceLength),
      key
    );
    if (!opened) return null;
    return JSON.parse(bytesToUtf8(opened)) as T;
  } catch {
    return null;
  }
}

export function looksEncrypted(blob: string): boolean {
  const trimmed = String(blob || '').trim();
  if (!trimmed) return false;
  if (trimmed.startsWith('enc1:')) return true;
  return !(trimmed.startsWith('{') || trimmed.startsWith('['));
}
