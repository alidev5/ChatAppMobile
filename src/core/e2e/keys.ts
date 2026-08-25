import nacl from 'tweetnacl';
import * as Keychain from 'react-native-keychain';
import { WORDS } from './wordlist';

const SERVICE = 'chatapp.e2e.keys';

export type E2eKey = { publicKey: string; secretKey: string };
export type StoredE2e = { current: E2eKey; previous: E2eKey[] };

nacl.setPRNG((x: Uint8Array, n: number) => {
  const cryptoObj = (globalThis as { crypto?: { getRandomValues?: (b: Uint8Array) => Uint8Array } })
    .crypto;
  const v = new Uint8Array(n);
  if (cryptoObj?.getRandomValues) cryptoObj.getRandomValues(v);
  else {
    let seed = Date.now() ^ Math.floor(Math.random() * 0xffffffff);
    for (let i = 0; i < n; i += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      v[i] = (seed >>> ((i & 3) * 8)) & 0xff;
    }
  }
  for (let i = 0; i < n; i += 1) x[i] = v[i];
});

function b64(bytes: Uint8Array): string {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } };
  }).Buffer;
  if (BufferImpl) return BufferImpl.from(bytes).toString('base64');
  let s = '';
  for (let i = 0; i < bytes.length; i += 1) s += String.fromCharCode(bytes[i]);
  return (globalThis as unknown as { btoa: (s: string) => string }).btoa(s);
}

function fromB64(s: string): Uint8Array {
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (s: string, enc: string) => Uint8Array };
  }).Buffer;
  if (BufferImpl) return new Uint8Array(BufferImpl.from(s, 'base64'));
  const bin = (globalThis as unknown as { atob: (s: string) => string }).atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function pairFromEntropy(entropy: Uint8Array): E2eKey {
  const secret = nacl.hash(entropy).subarray(0, nacl.box.secretKeyLength);
  const pair = nacl.box.keyPair.fromSecretKey(secret);
  return { publicKey: b64(pair.publicKey), secretKey: b64(pair.secretKey) };
}

export function generatePhrase(): { phrase: string; keys: E2eKey } {
  const entropy = nacl.randomBytes(16);
  const words = Array.from(entropy, b => WORDS[b]);
  return { phrase: words.join(' '), keys: pairFromEntropy(entropy) };
}

export function keysFromPhrase(phrase: string): E2eKey {
  const words = phrase.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length !== 16) throw new Error('Enter all 16 words');
  const entropy = new Uint8Array(16);
  for (let i = 0; i < 16; i += 1) {
    const idx = WORDS.indexOf(words[i]);
    if (idx < 0) throw new Error(`Unknown word: ${words[i]}`);
    entropy[i] = idx;
  }
  return pairFromEntropy(entropy);
}

export async function loadE2eStore(): Promise<StoredE2e | null> {
  const creds = await Keychain.getGenericPassword({ service: SERVICE });
  if (!creds || !creds.password) return null;
  try {
    const parsed = JSON.parse(creds.password) as StoredE2e;
    if (!parsed?.current?.publicKey || !parsed.current.secretKey) return null;
    return { current: parsed.current, previous: parsed.previous || [] };
  } catch {
    return null;
  }
}

export async function saveE2eStore(store: StoredE2e): Promise<void> {
  await Keychain.setGenericPassword('e2e', JSON.stringify(store), { service: SERVICE });
}

export async function rotateLocalKeys(next: E2eKey): Promise<StoredE2e> {
  const prev = (await loadE2eStore()) || { current: next, previous: [] };
  const previous = [prev.current, ...prev.previous]
    .filter(k => k.publicKey && k.publicKey !== next.publicKey)
    .slice(0, 4);
  const store = { current: next, previous };
  await saveE2eStore(store);
  return store;
}

export function decodeKey(b64Key: string): Uint8Array {
  return fromB64(b64Key);
}

export { b64, fromB64 };
