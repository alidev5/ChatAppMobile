import { encryptJson, decryptJson, deleteDek } from '../offline/crypto';
import { DocumentDirectoryPath, exists, unlink, writeFile, readFile, mkdir } from '@dr.pogodin/react-native-fs';
import type { GhostMessage } from './api';

const cacheSlot = (roomId: string) => `ghost-cache:${roomId}`;

export type GhostCachedMessage = GhostMessage & {
  content?: string | null;
  localUri?: string | null;
  mediaName?: string | null;
  hidden?: boolean;
};

function fileFor(roomId: string): string {
  return `${DocumentDirectoryPath}/ghost/msg-${roomId}.enc`;
}

async function ensureDir() {
  const dir = `${DocumentDirectoryPath}/ghost`;
  if (!(await exists(dir))) await mkdir(dir);
}

export async function loadGhostCache(roomId: string): Promise<GhostCachedMessage[]> {
  try {
    const file = fileFor(roomId);
    if (!(await exists(file))) return [];
    const blob = await readFile(file, 'utf8');
    const data = await decryptJson<GhostCachedMessage[]>(cacheSlot(roomId), blob);
    return Array.isArray(data) ? data.filter(m => !m.hidden) : [];
  } catch {
    return [];
  }
}

export async function saveGhostCache(roomId: string, messages: GhostCachedMessage[]): Promise<void> {
  await ensureDir();
  const live = messages.filter(m => !m.hidden).slice(-500);
  const blob = await encryptJson(cacheSlot(roomId), live);
  await writeFile(fileFor(roomId), blob, 'utf8');
}

export async function upsertGhostCacheMessage(roomId: string, row: GhostCachedMessage): Promise<GhostCachedMessage[]> {
  const list = await loadGhostCache(roomId);
  const next = list.some(m => m.id === row.id)
    ? list.map(m => (m.id === row.id ? { ...m, ...row } : m))
    : [...list, row];
  await saveGhostCache(roomId, next);
  return next;
}

export async function hideGhostCacheMessages(roomId: string, ids: string[]): Promise<GhostCachedMessage[]> {
  const set = new Set(ids);
  const list = (await loadGhostCache(roomId)).filter(m => !set.has(m.id));
  await saveGhostCache(roomId, list);
  return list;
}

export async function destroyGhostCache(roomId: string): Promise<void> {
  const file = fileFor(roomId);
  if (await exists(file)) await unlink(file);
  await deleteDek(cacheSlot(roomId));
}
