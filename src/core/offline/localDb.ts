import {
  CachesDirectoryPath,
  DocumentDirectoryPath,
  copyFile,
  downloadFile,
  exists,
  mkdir,
  readFile,
  unlink,
  writeFile,
} from '@dr.pogodin/react-native-fs';
import type {
  BlockedUser,
  ChatMessage,
  ConversationSummary,
  FriendRequestsResponse,
} from '../api/endpoints';
import { decryptJson, encryptJson, looksEncrypted, rotateDek } from './crypto';
import {
  decryptBytes,
  decryptFileToPath,
  looksEncryptedFile,
  readFileBytes,
  writeFileBytes,
} from '../e2e/fileBytes';
import { materializeLocalFile, toFsPath } from '../media/saveToDevice';

export type StoredMessage = ChatMessage & {
  pending?: boolean;
  failed?: boolean;
  localUri?: string | null;
  uploading?: boolean;
  uploadProgress?: number;
};

export type MessagingGate = {
  canMessage: boolean;
  blockedByMe: boolean;
  blockedByThem: boolean;
};

export type CachedAccount = {
  friends: { username: string }[];
  requests: FriendRequestsResponse;
  blocks: BlockedUser[];
  messaging?: Record<string, MessagingGate>;
};

export type CacheStatus = {
  encrypted: boolean;
  savedAt: string | null;
  conversationCount: number;
  messageCount: number;
};

function baseDir() {
  return DocumentDirectoryPath || CachesDirectoryPath || '';
}

function root(userId: string) {
  return `${baseDir()}/chapp-local/${String(userId).replace(/[^a-zA-Z0-9._-]/g, '_')}`;
}

async function ensureDir(path: string) {
  if (!path) throw new Error('No app storage path');
  if (!(await exists(path))) {
    await mkdir(path, { NSURLIsExcludedFromBackupKey: true });
  }
}

function convPath(userId: string) {
  return `${root(userId)}/conversations.enc`;
}

function accountPath(userId: string) {
  return `${root(userId)}/account.enc`;
}

function metaPath(userId: string) {
  return `${root(userId)}/meta.json`;
}

function msgPath(userId: string, conversationId: string) {
  return `${root(userId)}/messages/${String(conversationId).replace(/[^a-zA-Z0-9._-]/g, '_')}.enc`;
}

function mediaDir(userId: string) {
  return `${root(userId)}/media`;
}

async function writeEnc(userId: string, path: string, value: unknown) {
  await ensureDir(path.replace(/\/[^/]+$/, ''));
  const blob = await encryptJson(userId, value);
  await writeFile(path, blob, 'utf8');
}

async function readEnc<T>(userId: string, path: string): Promise<T | null> {
  if (!(await exists(path))) return null;
  const blob = await readFile(path, 'utf8');
  return decryptJson<T>(userId, blob);
}

export function persistableMessages(list: StoredMessage[]): StoredMessage[] {
  return list
    .filter(m => !(m.uploading && String(m.id).startsWith('recv_') && !m.localUri))
    .map(m => ({
      ...m,
      uploading: false,
      uploadProgress: undefined,
    }));
}

export async function saveConversations(userId: string, list: ConversationSummary[]): Promise<void> {
  if (!userId) return;
  await ensureDir(root(userId));
  await writeEnc(userId, convPath(userId), list);
  await writeMeta(userId, { conversationCount: list.length }).catch(() => {});
}

export async function loadConversations(userId: string): Promise<ConversationSummary[]> {
  const data = await readEnc<ConversationSummary[]>(userId, convPath(userId));
  return Array.isArray(data) ? data : [];
}

export async function saveConvMessages(
  userId: string,
  conversationId: string,
  list: StoredMessage[]
): Promise<void> {
  if (!userId || !conversationId) return;
  await ensureDir(`${root(userId)}/messages`);
  await writeEnc(userId, msgPath(userId, conversationId), persistableMessages(list));
}

export async function loadConvMessages(
  userId: string,
  conversationId: string
): Promise<StoredMessage[]> {
  const data = await readEnc<StoredMessage[]>(userId, msgPath(userId, conversationId));
  return Array.isArray(data) ? data : [];
}

export async function clearConvMessages(userId: string, conversationId: string): Promise<void> {
  const path = msgPath(userId, conversationId);
  if (await exists(path)) await unlink(path);
}

export async function saveAccountCache(userId: string, account: CachedAccount): Promise<void> {
  if (!userId) return;
  await ensureDir(root(userId));
  let messaging = account.messaging;
  if (messaging === undefined) {
    const prev = await loadAccountCache(userId);
    messaging = prev?.messaging || {};
  }
  await writeEnc(userId, accountPath(userId), {
    friends: account.friends,
    requests: account.requests,
    blocks: account.blocks,
    messaging,
  });
}

export async function loadAccountCache(userId: string): Promise<CachedAccount | null> {
  const data = await readEnc<CachedAccount>(userId, accountPath(userId));
  if (!data || typeof data !== 'object') return null;
  return {
    friends: Array.isArray(data.friends) ? data.friends : [],
    requests: data.requests || { incoming: [], outgoing: [] },
    blocks: Array.isArray(data.blocks) ? data.blocks : [],
    messaging:
      data.messaging && typeof data.messaging === 'object' && !Array.isArray(data.messaging)
        ? data.messaging
        : {},
  };
}

async function writeMeta(
  userId: string,
  extra?: { conversationCount?: number; messageCount?: number }
) {
  await ensureDir(root(userId));
  let conversationCount = extra?.conversationCount ?? 0;
  let messageCount = extra?.messageCount ?? 0;
  try {
    const prev = JSON.parse(await readFile(metaPath(userId), 'utf8')) as CacheStatus;
    if (extra?.conversationCount == null) conversationCount = prev.conversationCount || 0;
    if (extra?.messageCount == null) messageCount = prev.messageCount || 0;
  } catch {
    // first write
  }
  const blob = await encryptJson(userId, { probe: true }).catch(() => '');
  const status: CacheStatus & { v: number } = {
    v: 1,
    encrypted: looksEncrypted(blob),
    savedAt: new Date().toISOString(),
    conversationCount,
    messageCount,
  };
  await writeFile(metaPath(userId), JSON.stringify(status), 'utf8');
}

export async function getCacheStatus(userId: string): Promise<CacheStatus> {
  const empty: CacheStatus = {
    encrypted: false,
    savedAt: null,
    conversationCount: 0,
    messageCount: 0,
  };
  if (!userId) return empty;
  const path = metaPath(userId);
  const encPath = convPath(userId);
  try {
    if (await exists(path)) {
      const parsed = JSON.parse(await readFile(path, 'utf8')) as CacheStatus;
      if (parsed && typeof parsed === 'object') {
        return {
          encrypted: !!parsed.encrypted,
          savedAt: parsed.savedAt || null,
          conversationCount: parsed.conversationCount || 0,
          messageCount: parsed.messageCount || 0,
        };
      }
    }
    if (await exists(encPath)) {
      const blob = await readFile(encPath, 'utf8');
      const list = await decryptJson<ConversationSummary[]>(userId, blob);
      return {
        encrypted: looksEncrypted(blob),
        savedAt: null,
        conversationCount: Array.isArray(list) ? list.length : 0,
        messageCount: 0,
      };
    }
  } catch {
    // ignore
  }
  return empty;
}

/** App-private copy for chat history (not the gallery). */
export async function stashChatMedia(
  userId: string,
  key: string,
  fromUri: string,
  fileName: string
): Promise<string> {
  const dir = mediaDir(userId);
  await ensureDir(dir);
  const safeKey = String(key || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const safeName = String(fileName || 'file').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 80);
  const dest = `${dir}/${safeKey}-${safeName}`;
  if (!(await exists(dest))) {
    try {
      const src = fromUri.startsWith('content://') ? fromUri : toFsPath(fromUri);
      await copyFile(src, dest);
    } catch {
      const tmp = await materializeLocalFile(fromUri, fileName);
      await copyFile(toFsPath(tmp), dest);
    }
  }
  return dest.startsWith('file://') ? dest : `file://${dest}`;
}

function fileUri(path: string): string {
  return path.startsWith('file://') ? path : `file://${path}`;
}

async function unlockIfNeeded(path: string, fileKey?: string | null): Promise<string | null> {
  const packed = await readFileBytes(path);
  if (!looksEncryptedFile(packed)) return fileUri(path);
  if (!fileKey) return null;
  const plain = decryptBytes(packed, fileKey);
  if (!plain) return null;
  await writeFileBytes(path, plain);
  return fileUri(path);
}

export async function cacheRemoteMedia(
  userId: string,
  messageId: string,
  fromUrl: string,
  fileName: string,
  fileKey?: string | null
): Promise<string | null> {
  if (!userId || !fromUrl || fromUrl.startsWith('p2p:') || fromUrl.startsWith('file:')) {
    return null;
  }
  const dir = mediaDir(userId);
  await ensureDir(dir);
  const safeKey = String(messageId || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80);
  const safeName = String(fileName || 'file').replace(/[/\\?%*:|"<>]/g, '_').slice(0, 80);
  const dest = `${dir}/${safeKey}-${safeName}`;
  if (await exists(dest)) return unlockIfNeeded(dest, fileKey);

  const tmp = `${dest}.encf`;
  const result = await downloadFile({ fromUrl, toFile: tmp }).promise;
  if (result.statusCode && result.statusCode >= 400) {
    if (await exists(tmp)) await unlink(tmp);
    return null;
  }
  if (!(await exists(tmp))) return null;

  if (fileKey) {
    const ok = await decryptFileToPath(tmp, dest, fileKey);
    await unlink(tmp).catch(() => {});
    if (!ok || !(await exists(dest))) return null;
    return fileUri(dest);
  }

  const packed = await readFileBytes(tmp);
  if (looksEncryptedFile(packed)) {
    await copyFile(tmp, dest).catch(() => {});
    await unlink(tmp).catch(() => {});
    return null;
  }
  await copyFile(tmp, dest);
  await unlink(tmp).catch(() => {});
  if (!(await exists(dest))) return null;
  return fileUri(dest);
}

export async function rotateUserCache(userId: string): Promise<void> {
  const convs = await loadConversations(userId);
  const account = await loadAccountCache(userId);
  const byConv: Record<string, StoredMessage[]> = {};
  for (const c of convs) {
    byConv[c.id] = await loadConvMessages(userId, c.id);
  }
  await rotateDek(userId);
  await saveConversations(userId, convs);
  for (const [id, list] of Object.entries(byConv)) {
    await saveConvMessages(userId, id, list);
  }
  if (account) await saveAccountCache(userId, account);
}

export function isOfflineError(err: unknown): boolean {
  const status = (err as { status?: number } | null)?.status;
  if (status === 401 || status === 403 || status === 400 || status === 404 || status === 413 || status === 422) {
    return false;
  }
  if (status === 0 || status === 408 || status === 502 || status === 503 || status === 504) return true;
  const msg = err instanceof Error ? err.message : String(err || '');
  return /network|timeout|timed out|not connected|failed to fetch|internet|unreachable|econn|enotfound|offline|abort|socket/i.test(
    msg
  );
}
