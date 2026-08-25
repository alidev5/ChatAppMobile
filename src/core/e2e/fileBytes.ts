import { readFile, writeFile } from '@dr.pogodin/react-native-fs';
import nacl from 'tweetnacl';
import { materializeLocalFile, toFsPath } from '../media/saveToDevice';
import { b64, fromB64 } from './keys';

const MAGIC = new Uint8Array([0x65, 0x6e, 0x63, 0x66, 0x31]); // encf1

export function newFileKey(): string {
  return b64(nacl.randomBytes(nacl.secretbox.keyLength));
}

export function looksEncryptedFile(bytes: Uint8Array): boolean {
  if (bytes.length < MAGIC.length) return false;
  for (let i = 0; i < MAGIC.length; i += 1) {
    if (bytes[i] !== MAGIC[i]) return false;
  }
  return true;
}

export function encryptBytes(plain: Uint8Array, keyB64: string): Uint8Array {
  const key = fromB64(keyB64);
  const nonce = nacl.randomBytes(nacl.secretbox.nonceLength);
  const boxed = nacl.secretbox(plain, nonce, key);
  const out = new Uint8Array(MAGIC.length + nonce.length + boxed.length);
  out.set(MAGIC, 0);
  out.set(nonce, MAGIC.length);
  out.set(boxed, MAGIC.length + nonce.length);
  return out;
}

export function decryptBytes(packed: Uint8Array, keyB64: string): Uint8Array | null {
  const raw = looksEncryptedFile(packed) ? packed.subarray(MAGIC.length) : packed;
  if (raw.length <= nacl.secretbox.nonceLength) return null;
  try {
    return nacl.secretbox.open(
      raw.subarray(nacl.secretbox.nonceLength),
      raw.subarray(0, nacl.secretbox.nonceLength),
      fromB64(keyB64)
    );
  } catch {
    return null;
  }
}

export async function readFileBytes(pathOrUri: string): Promise<Uint8Array> {
  const b64data = await readFile(toFsPath(pathOrUri), 'base64');
  return fromB64(b64data);
}

export async function writeFileBytes(path: string, bytes: Uint8Array): Promise<void> {
  await writeFile(path, b64(bytes), 'base64');
}

/** Scramble a local photo/file to `destPath`. Returns the file key for the E2E boxes. */
export async function encryptFileForUpload(fromUri: string, destPath: string): Promise<string> {
  const src = fromUri.startsWith('content://')
    ? await materializeLocalFile(fromUri, 'upload')
    : fromUri;
  const plain = await readFileBytes(src);
  const fileKey = newFileKey();
  await writeFileBytes(destPath, encryptBytes(plain, fileKey));
  return fileKey;
}

export async function decryptFileToPath(
  fromPath: string,
  destPath: string,
  fileKey: string
): Promise<boolean> {
  const packed = await readFileBytes(fromPath);
  const plain = decryptBytes(packed, fileKey);
  if (!plain) return false;
  await writeFileBytes(destPath, plain);
  return true;
}
