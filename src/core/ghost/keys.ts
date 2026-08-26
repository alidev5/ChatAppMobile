import nacl from 'tweetnacl';
import * as Keychain from 'react-native-keychain';
import { b64, type E2eKey } from '../e2e/keys';

const SERVICE = 'chatapp.ghost.keys';

type KeyMap = Record<string, E2eKey>;

async function readMap(): Promise<KeyMap> {
  const creds = await Keychain.getGenericPassword({ service: SERVICE });
  if (!creds || !creds.password) return {};
  try {
    const parsed = JSON.parse(creds.password) as KeyMap;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function writeMap(map: KeyMap): Promise<void> {
  await Keychain.setGenericPassword('ghost-keys', JSON.stringify(map), { service: SERVICE });
}

export function generateGhostKey(): E2eKey {
  const pair = nacl.box.keyPair();
  return { publicKey: b64(pair.publicKey), secretKey: b64(pair.secretKey) };
}

export async function saveGhostKey(roomId: string, key: E2eKey): Promise<void> {
  const map = await readMap();
  map[roomId] = key;
  await writeMap(map);
}

export async function loadGhostKey(roomId: string): Promise<E2eKey | null> {
  const map = await readMap();
  return map[roomId] || null;
}

export async function deleteGhostKey(roomId: string): Promise<void> {
  const map = await readMap();
  delete map[roomId];
  await writeMap(map);
}
