import { encryptJson, decryptJson } from '../offline/crypto';
import { DocumentDirectoryPath, exists, unlink, writeFile, readFile, mkdir } from '@dr.pogodin/react-native-fs';

export type GhostLastMessage = {
  id: string;
  content: string | null;
  senderMemberId: string;
  createdAt: string;
  status?: 'sent' | 'delivered' | 'seen';
};

export type GhostLocalRoom = {
  roomId: string;
  localName: string;
  memberId: string;
  ordinal: number;
  token: string;
  expiresAt: string;
  createdAt: string;
  joinCode?: string;
  otherPublicKey?: string | null;
  otherMemberId?: string | null;
  otherOrdinal?: number | null;
  unreadCount?: number;
  lastMessage?: GhostLastMessage | null;
  lastMessageAt?: string | null;
  otherInChat?: boolean;
};

const FILE = `${DocumentDirectoryPath}/ghost/rooms.enc`;
const SLOT = 'ghost-local';

async function ensureDir() {
  const dir = `${DocumentDirectoryPath}/ghost`;
  if (!(await exists(dir))) await mkdir(dir);
}

async function readAll(): Promise<GhostLocalRoom[]> {
  try {
    if (!(await exists(FILE))) return [];
    const blob = await readFile(FILE, 'utf8');
    const data = await decryptJson<GhostLocalRoom[]>(SLOT, blob);
    return Array.isArray(data) ? data : [];
  } catch {
    return [];
  }
}

async function writeAll(list: GhostLocalRoom[]): Promise<void> {
  await ensureDir();
  const blob = await encryptJson(SLOT, list);
  await writeFile(FILE, blob, 'utf8');
}

export async function listLocalGhostRooms(): Promise<GhostLocalRoom[]> {
  const now = Date.now();
  const list = await readAll();
  const live = list.filter(r => new Date(r.expiresAt).getTime() > now);
  if (live.length !== list.length) await writeAll(live);
  return live.sort((a, b) =>
    String(b.lastMessageAt || b.createdAt).localeCompare(String(a.lastMessageAt || a.createdAt))
  );
}

export async function upsertLocalGhostRoom(room: GhostLocalRoom): Promise<void> {
  const list = await readAll();
  const prev = list.find(r => r.roomId === room.roomId);
  const next = [{ ...prev, ...room }, ...list.filter(r => r.roomId !== room.roomId)];
  await writeAll(next);
}

export async function patchLocalGhostRoom(
  roomId: string,
  patch: Partial<GhostLocalRoom>
): Promise<void> {
  const list = await readAll();
  await writeAll(list.map(r => (r.roomId === roomId ? { ...r, ...patch } : r)));
}

export async function bumpGhostUnread(roomId: string, last: GhostLastMessage, viewing: boolean): Promise<void> {
  const list = await readAll();
  await writeAll(
    list.map(r => {
      if (r.roomId !== roomId) return r;
      const unread = viewing ? 0 : (r.unreadCount || 0) + 1;
      return { ...r, lastMessage: last, lastMessageAt: last.createdAt, unreadCount: unread };
    })
  );
}

export async function clearGhostUnread(roomId: string): Promise<void> {
  await patchLocalGhostRoom(roomId, { unreadCount: 0 });
}

export async function removeLocalGhostRoom(roomId: string): Promise<void> {
  const list = await readAll();
  await writeAll(list.filter(r => r.roomId !== roomId));
}

export async function wipeAllExpiredLocal(): Promise<string[]> {
  const now = Date.now();
  const list = await readAll();
  const gone = list.filter(r => new Date(r.expiresAt).getTime() <= now).map(r => r.roomId);
  if (gone.length) await writeAll(list.filter(r => !gone.includes(r.roomId)));
  return gone;
}

export async function wipeGhostFile(): Promise<void> {
  if (await exists(FILE)) await unlink(FILE);
}
