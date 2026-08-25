import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { AppState } from 'react-native';
import {
  api,
  ChatMessage,
  ConversationSummary,
  DeleteMessageScope,
  MessageStatus,
  MessageType,
  ReplyTo,
  SendMessagePayload,
} from '../api/endpoints';
import { ApiError } from '../api/client';
import {
  isSocketConnected,
  waitUntilSocketConnected,
  markDelivered,
  markSeen,
  onMessageStatus,
  onNewMessage,
  onSocketConnect,
  sendMessage,
} from '../socket';
import { useSession } from './SessionContext';
import { useE2e } from '../e2e/E2eContext';
import { getP2pLocalUri, rememberP2pFile, startP2pSend } from '../p2p/engine';
import { isIncomingP2p, p2pMediaUrl, p2pTransferIdFromUrl } from '../p2p/types';
import { CachesDirectoryPath, DocumentDirectoryPath, unlink } from '@dr.pogodin/react-native-fs';
import { encryptFileForUpload } from '../e2e/fileBytes';
import { markSavedToPhone, guessMime } from '../media/saveToDevice';
import { canMarkSeen, setReadingChat } from '../chat/visibility';
import { getPrivacy } from '../privacy';
import {
  cacheRemoteMedia,
  clearConvMessages,
  getCacheStatus,
  isOfflineError,
  loadConvMessages,
  loadConversations,
  saveAccountCache,
  saveConvMessages,
  saveConversations,
  stashChatMedia,
  type CacheStatus,
} from '../offline/localDb';

export type LocalMessage = ChatMessage & {
  pending?: boolean;
  failed?: boolean;
  failReason?: string | null;
  localUri?: string | null;
  uploading?: boolean;
  uploadProgress?: number;
  fileKey?: string | null;
};

type LocalMediaInput = {
  type: 'image' | 'file' | 'video';
  localUri: string;
  mediaName: string;
  mediaMimeType: string;
};

type ChatContextValue = {
  conversations: ConversationSummary[];
  cacheStatus: CacheStatus;
  refreshConversations: () => Promise<void>;
  messagesFor: (conversationId: string) => LocalMessage[];
  loadMessages: (conversationId: string) => Promise<void>;
  hydrateConversation: (conversationId: string) => Promise<void>;
  pullMessage: (messageId: string) => Promise<void>;
  ingestPrefetchedMessages: () => Promise<void>;
  loadOlderMessages: (conversationId: string) => Promise<boolean>;
  send: (conversationId: string, content: string, opts?: { replyTo?: ReplyTo | null }) => Promise<void>;
  sendLocalMedia: (
    conversationId: string,
    media: LocalMediaInput,
    opts?: { replyTo?: ReplyTo | null }
  ) => Promise<void>;
  sendDirectMedia: (
    conversationId: string,
    media: LocalMediaInput & { size: number },
    opts?: { replyTo?: ReplyTo | null }
  ) => Promise<void>;
  recordP2pFile: (info: {
    conversationId: string;
    transferId: string;
    fileName: string;
    mime: string;
    size: number;
    localUri: string;
    direction: 'send' | 'receive';
  }) => Promise<void>;
  beginP2pReceive: (info: {
    conversationId: string;
    transferId: string;
    fileName: string;
    mime: string;
    size: number;
    fromUserId: string;
  }) => void;
  applyTransferProgress: (p: {
    conversationId: string;
    transferId: string;
    sent: number;
    total: number;
  }) => void;
  failActiveP2p: (reason?: string) => void;
  setActiveConversation: (conversationId: string | null) => void;
  retry: (conversationId: string, clientMsgId: string) => Promise<void>;
  acknowledgeMessages: (conversationId: string, messages: LocalMessage[]) => void;
  editMessage: (conversationId: string, messageId: string, content: string) => Promise<void>;
  deleteMessage: (
    conversationId: string,
    messageId: string,
    scope?: DeleteMessageScope
  ) => Promise<void>;
  hideMessages: (conversationId: string, messageIds: string[]) => Promise<void>;
  clearConversation: (conversationId: string) => Promise<void>;
  deleteConversations: (conversationIds: string[]) => Promise<void>;
  openConversationWith: (username: string) => Promise<ConversationSummary>;
};

const ChatContext = createContext<ChatContextValue | null>(null);

function randomClientId(): string {
  return `c_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeMessage(message: ChatMessage): ChatMessage {
  return {
    ...message,
    type: message.type || 'text',
    mediaUrl: message.mediaUrl ?? null,
    mediaName: message.mediaName ?? null,
    mediaMimeType: message.mediaMimeType ?? null,
    status: message.status || 'sent',
    e2e: message.e2e ?? null,
  };
}

function withP2pLocal(message: ChatMessage): LocalMessage {
  const transferId = p2pTransferIdFromUrl(message.mediaUrl);
  const localUri = getP2pLocalUri(transferId) || undefined;
  return localUri ? { ...message, localUri } : { ...message };
}

function mergeCachedWithMemory(cached: LocalMessage[], existing: LocalMessage[]): LocalMessage[] {
  if (!existing.length) return cached;
  if (!cached.length) return existing;
  const have = new Set(existing.map(m => m.id));
  const missing = cached.filter(m => !have.has(m.id));
  if (!missing.length) return existing;
  return [...missing, ...existing].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime()
  );
}

const loadMessagesInFlight = new Map<string, Promise<void>>();
let priorityChatId: string | null = null;

export function setPriorityChat(conversationId: string | null) {
  priorityChatId = conversationId;
}

function newestSyncedAt(list: LocalMessage[]): string | null {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (!m?.pending && !m?.failed && m.createdAt) return m.createdAt;
  }
  return null;
}

function mergeMessages(existing: LocalMessage[], incoming: LocalMessage[]): LocalMessage[] {
  const incomingById = new Map(incoming.map(m => [m.id, m]));
  const incomingByClient = new Map(
    incoming.filter(m => m.clientMsgId).map(m => [String(m.clientMsgId), m])
  );

  const isServerId = (id: string | undefined) =>
    !!id && !String(id).startsWith('c_') && !String(id).startsWith('recv_');

  const mergeOne = (prev: LocalMessage, inc: LocalMessage): LocalMessage => {
    const keepP2p =
      prev.mediaUrl &&
      inc.mediaUrl &&
      prev.mediaUrl !== inc.mediaUrl &&
      !!p2pTransferIdFromUrl(prev.mediaUrl);
    const confirmed = isServerId(inc.id);
    const buffered =
      peekBufferedStatus(String(inc.id)) || peekBufferedStatus(String(prev.id));
    const candidates: MessageStatus[] = [
      prev.status || 'sent',
      inc.status || 'sent',
      ...(buffered ? [buffered] : []),
    ];
    const bestStatus = candidates.reduce((a, b) =>
      STATUS_RANK[b] > STATUS_RANK[a] ? b : a
    );
    return {
      ...prev,
      ...inc,
      createdAt: prev.createdAt || inc.createdAt,
      mediaUrl: keepP2p ? prev.mediaUrl : inc.mediaUrl || prev.mediaUrl,
      localUri: prev.localUri || inc.localUri,
      status: bestStatus,
      // Server payloads never include pending/failed — clear sticky local flags once confirmed.
      pending: confirmed ? false : (inc.pending ?? prev.pending),
      failed: confirmed ? false : (inc.failed ?? prev.failed),
      failReason: confirmed ? null : (inc.failReason ?? prev.failReason),
      uploading: confirmed ? false : (inc.uploading ?? prev.uploading),
      uploadProgress: inc.uploadProgress ?? prev.uploadProgress,
      fileKey: inc.fileKey || prev.fileKey,
    };
  };

  const seen = new Set<string>();
  const next: LocalMessage[] = [];
  for (const m of existing) {
    const inc = incomingById.get(m.id) || (m.clientMsgId ? incomingByClient.get(m.clientMsgId) : undefined);
    const merged = inc ? mergeOne(m, inc) : m;
    next.push(merged);
    seen.add(merged.id);
    if (merged.clientMsgId) seen.add(`c:${merged.clientMsgId}`);
  }
  for (const m of incoming) {
    if (seen.has(m.id) || (m.clientMsgId && seen.has(`c:${m.clientMsgId}`))) continue;
    const t = new Date(m.createdAt).getTime();
    let i = next.length;
    while (i > 0 && new Date(next[i - 1].createdAt).getTime() > t) i -= 1;
    next.splice(i, 0, m);
    seen.add(m.id);
    if (m.clientMsgId) seen.add(`c:${m.clientMsgId}`);
  }
  return next;
}

function mediaTypeFromMime(mime: string): MessageType {
  const kind = String(mime || '').toLowerCase();
  if (kind.startsWith('video/')) return 'video';
  if (kind.startsWith('image/')) return 'image';
  return 'file';
}

function pushPreview(
  type: MessageType | undefined,
  content: string | null | undefined,
  mediaName: string | null | undefined
): string {
  if (type === 'image') return 'Photo';
  if (type === 'video') return 'Video';
  if (type === 'file') return mediaName || 'File';
  const text = String(content || '').replace(/\s+/g, ' ').trim();
  return text || 'New message';
}

function emitDelivered(messageId: string) {
  if (isSocketConnected()) markDelivered(messageId);
  api.markDeliveredRest(messageId).catch(() => {});
}

function emitSeen(opts: {
  messageId?: string;
  conversationId?: string;
  messageIds?: string[];
}) {
  if (isSocketConnected()) markSeen(opts);
  api.markSeenRest(opts).catch(() => {});
}

function emitConversationRead(conversationId: string) {
  api.markConversationRead(conversationId).catch(() => {});
}

const STATUS_RANK: Record<MessageStatus, number> = { sent: 0, delivered: 1, seen: 2 };
const pendingStatusById = new Map<string, MessageStatus>();

function rememberStatus(messageId: string, status: MessageStatus) {
  const prev = pendingStatusById.get(messageId);
  if (prev && STATUS_RANK[status] < STATUS_RANK[prev]) return;
  pendingStatusById.set(messageId, status);
  if (pendingStatusById.size > 400) {
    const first = pendingStatusById.keys().next().value;
    if (first) pendingStatusById.delete(first);
  }
}

function peekBufferedStatus(messageId: string): MessageStatus | undefined {
  return pendingStatusById.get(messageId);
}

function takeBufferedStatus(messageId: string): MessageStatus | undefined {
  const status = pendingStatusById.get(messageId);
  if (status) pendingStatusById.delete(messageId);
  return status;
}

function mergeConversationList(
  prev: ConversationSummary[],
  list: ConversationSummary[],
  userId: string,
  activeId: string | null,
  messagesByConv: Record<string, LocalMessage[]> = {}
): ConversationSummary[] {
  return list.map(c => {
    const local = prev.find(p => p.id === c.id);
    let next = c;
    if (activeId && c.id === activeId) next = { ...next, unreadCount: 0 };
    if (
      local &&
      (local.unreadCount || 0) === 0 &&
      (c.unreadCount || 0) > 0
    ) {
      const lastMine =
        local.lastMessage &&
        String(local.lastMessage.senderId) === String(userId) &&
        c.lastMessage &&
        String(c.lastMessage.id) === String(local.lastMessage.id);
      if (lastMine) next = { ...next, unreadCount: 0 };
    }
    // Never let a REST refresh downgrade ticks the socket already advanced.
    if (
      local?.lastMessage &&
      c.lastMessage &&
      String(local.lastMessage.id) === String(c.lastMessage.id)
    ) {
      const localStatus = local.lastMessage.status || 'sent';
      const remoteStatus = c.lastMessage.status || 'sent';
      if (STATUS_RANK[localStatus] > STATUS_RANK[remoteStatus]) {
        next = {
          ...next,
          lastMessage: { ...next.lastMessage!, status: localStatus },
        };
      }
    }
    if (
      local?.lastMessage &&
      p2pTransferIdFromUrl(local.lastMessage.mediaUrl) &&
      (local.lastMessageAt || '') >= (c.lastMessageAt || '')
    ) {
      const stillThere = (messagesByConv[c.id] || []).some(
        m =>
          m.mediaUrl === local.lastMessage?.mediaUrl &&
          !m.failed &&
          !m.deletedAt
      );
      if (stillThere) {
        next = {
          ...next,
          lastMessage: local.lastMessage,
          lastMessageAt: local.lastMessageAt,
        };
      }
    }
    return next;
  });
}

function conversationPreviewFrom(list: LocalMessage[]): Pick<
  ConversationSummary,
  'lastMessage' | 'lastMessageAt'
> {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const m = list[i];
    if (m.failed || m.deletedAt) continue;
    return {
      lastMessageAt: m.createdAt,
      lastMessage: {
        id: m.id,
        type: m.type,
        content: m.content,
        mediaUrl: m.mediaUrl,
        mediaName: m.mediaName,
        senderId: m.senderId,
        createdAt: m.createdAt,
        status: m.status,
      },
    };
  }
  return { lastMessage: null, lastMessageAt: null };
}

async function cacheMediaFor(
  userId: string,
  conversationId: string,
  list: LocalMessage[],
  apply: (messageId: string, localUri: string) => void
) {
  for (const m of list) {
    if (m.localUri || !m.mediaUrl || p2pTransferIdFromUrl(m.mediaUrl)) continue;
    try {
      const uri = await cacheRemoteMedia(
        userId,
        m.id,
        m.mediaUrl,
        m.mediaName || 'file',
        m.fileKey
      );
      if (uri) apply(m.id, uri);
    } catch {
      // best-effort disk cache
    }
  }
}

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user } = useSession();
  const { encryptChat, decryptChat, status: e2eStatus } = useE2e();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, LocalMessage[]>>({});
  const [cacheStatus, setCacheStatus] = useState<CacheStatus>({
    encrypted: false,
    savedAt: null,
    conversationCount: 0,
    messageCount: 0,
  });
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const messagesRef = useRef(messagesByConv);
  messagesRef.current = messagesByConv;
  const deliveredSent = useRef(new Set<string>());
  const seenSent = useRef(new Set<string>());
  const activeConversationId = useRef<string | null>(null);

  const revealMessage = useCallback(
    (message: LocalMessage): LocalMessage => {
      if (!user || !message.e2e) return message;
      const plain = decryptChat(message.e2e, String(message.senderId) === String(user.id));
      if (!plain) return message;
      return {
        ...message,
        content: plain.text,
        mediaUrl: message.mediaUrl || plain.mediaUrl || null,
        fileKey: plain.fileKey || message.fileKey || null,
      };
    },
    [user, decryptChat]
  );

  const peerPublicKey = useCallback((conversationId: string) => {
    return conversationsRef.current.find(c => c.id === conversationId)?.otherE2ePublicKey || '';
  }, []);

  const wrapE2e = useCallback(
    (
      conversationId: string,
      text: string | null,
      mediaUrl?: string | null,
      theirKey?: string,
      fileKey?: string | null
    ) => {
      const their = theirKey || peerPublicKey(conversationId);
      if (e2eStatus !== 'ready' || !their) {
        throw new Error('This person has not set up encryption yet');
      }
      return encryptChat(
        { text, mediaUrl: mediaUrl || null, fileKey: fileKey || null },
        their
      );
    },
    [e2eStatus, encryptChat, peerPublicKey]
  );

  const setActiveConversation = useCallback((conversationId: string | null) => {
    activeConversationId.current = conversationId;
    setReadingChat(conversationId);
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../push/fcm').setActiveConversationForPush(conversationId);
    } catch {
      // FCM is optional
    }
    if (conversationId) {
      setConversations(prev =>
        prev.map(c => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
      );
    }
  }, []);

  const refreshConversations = useCallback(async () => {
    if (!user) return;
    let list: ConversationSummary[];
    try {
      list = await api.getConversations();
    } catch {
      const cached = await loadConversations(user.id);
      if (cached.length) {
        setConversations(prev => (prev.length ? prev : cached));
      }
      return;
    }
    const next = mergeConversationList(
      conversationsRef.current,
      list,
      user.id,
      activeConversationId.current,
      messagesRef.current
    ).map(c => {
      const lm = c.lastMessage;
      if (!lm?.e2e) return c;
      const plain = decryptChat(lm.e2e, String(lm.senderId) === String(user.id));
      if (!plain) return c;
      return { ...c, lastMessage: { ...lm, content: plain.text } };
    });
    setConversations(next);
    void saveConversations(user.id, next)
      .then(() => getCacheStatus(user.id))
      .then(setCacheStatus)
      .catch(() => {});
  }, [user, decryptChat]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const inflight = loadMessagesInFlight.get(conversationId);
    if (inflight) return inflight;

    const run = (async () => {
      const uid = user?.id;
      const inMemory = messagesRef.current[conversationId] || [];
      let cached: LocalMessage[] = inMemory;
      if (uid && inMemory.length === 0) {
        cached = ((await loadConvMessages(uid, conversationId)) as LocalMessage[]).map(revealMessage);
        for (const m of cached) {
          const tid = p2pTransferIdFromUrl(m.mediaUrl);
          if (tid && m.localUri) rememberP2pFile(tid, m.localUri);
        }
        if (cached.length) {
          setMessagesByConv(prev => {
            if ((prev[conversationId] || []).length) return prev;
            return { ...prev, [conversationId]: cached };
          });
        }
      }

      const have = messagesRef.current[conversationId]?.length
        ? messagesRef.current[conversationId]
        : cached;
      const after = newestSyncedAt(have);

      try {
        const fetched = (
          await (async () => {
            try {
              return await api.getMessages(
                conversationId,
                after ? { after, limit: 50 } : { limit: 40 }
              );
            } catch (err) {
              if (after) return await api.getMessages(conversationId, { limit: 40 });
              throw err;
            }
          })()
        ).map(m => revealMessage(withP2pLocal(normalizeMessage(m))));
        if (!fetched.length && have.length) return;

        setMessagesByConv(prev => {
          const existing = prev[conversationId]?.length ? prev[conversationId] : have;
          return { ...prev, [conversationId]: mergeMessages(existing, fetched) };
        });

        if (uid) {
          const toCache = (messagesRef.current[conversationId] || []).filter(
            m => m.mediaUrl && !m.localUri && !p2pTransferIdFromUrl(m.mediaUrl)
          );
          void (async () => {
            for (const m of toCache) {
              try {
                const uri = await cacheRemoteMedia(
                  uid,
                  m.id,
                  String(m.mediaUrl),
                  m.mediaName || 'file',
                  m.fileKey
                );
                if (!uri) continue;
                setMessagesByConv(prev => ({
                  ...prev,
                  [conversationId]: (prev[conversationId] || []).map(x =>
                    x.id === m.id ? { ...x, localUri: x.localUri || uri } : x
                  ),
                }));
              } catch {
                // keep the live bubble; media cache is best-effort
              }
            }
          })();
        }
      } catch {
        if (cached.length) {
          setMessagesByConv(prev => ({
            ...prev,
            [conversationId]: prev[conversationId]?.length ? prev[conversationId] : cached,
          }));
        }
      }
    })();

    loadMessagesInFlight.set(conversationId, run);
    try {
      await run;
    } finally {
      if (loadMessagesInFlight.get(conversationId) === run) {
        loadMessagesInFlight.delete(conversationId);
      }
    }
  }, [user, revealMessage]);

  const loadOlderMessages = useCallback(async (conversationId: string) => {
    const current = messagesRef.current[conversationId] || [];
    const oldest = current.find(m => !m.pending && !m.failed);
    if (!oldest) return false;
    const older = (
      await api.getMessages(conversationId, {
        before: oldest.createdAt,
        limit: 40,
      })
    ).map(m => revealMessage(withP2pLocal(normalizeMessage(m))));
    if (older.length === 0) return false;
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: [...older, ...(prev[conversationId] || [])],
    }));
    if (user) {
      void cacheMediaFor(user.id, conversationId, older, (messageId, localUri) => {
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(x =>
            x.id === messageId ? { ...x, localUri: x.localUri || localUri } : x
          ),
        }));
      });
    }
    return true;
  }, [revealMessage, user]);

  const upsertIncoming = useCallback((raw: ChatMessage): LocalMessage => {
    const message = revealMessage(withP2pLocal(normalizeMessage(raw)));
    const buffered = takeBufferedStatus(String(message.id));
    if (buffered && STATUS_RANK[buffered] > STATUS_RANK[message.status || 'sent']) {
      message.status = buffered;
    }
    setMessagesByConv(prev => {
      const list = prev[String(message.conversationId)] || [];
      if (list.some(m => m.id === message.id)) {
        return {
          ...prev,
          [String(message.conversationId)]: list.map(m =>
            m.id === message.id
              ? {
                  ...m,
                  ...message,
                  pending: false,
                  failed: false,
                  uploading: false,
                  localUri: m.localUri || message.localUri,
                  status:
                    STATUS_RANK[message.status || 'sent'] >= STATUS_RANK[m.status || 'sent']
                      ? message.status
                      : m.status,
                }
              : m
          ),
        };
      }
      if (message.clientMsgId && list.some(m => m.clientMsgId === message.clientMsgId)) {
        return {
          ...prev,
          [String(message.conversationId)]: list.map(m =>
            m.clientMsgId === message.clientMsgId
              ? {
                  ...message,
                  pending: false,
                  failed: false,
                  uploading: false,
                  localUri: m.localUri,
                  status:
                    STATUS_RANK[message.status || 'sent'] >= STATUS_RANK[m.status || 'sent']
                      ? message.status
                      : m.status,
                }
              : m
          ),
        };
      }
      if (message.mediaUrl && list.some(m => m.mediaUrl === message.mediaUrl)) {
        return {
          ...prev,
          [String(message.conversationId)]: list.map(m =>
            m.mediaUrl === message.mediaUrl
              ? {
                  ...message,
                  localUri: m.localUri || message.localUri,
                  pending:
                    isIncomingP2p(m) && (m.uploading || m.pending) ? true : false,
                  failed: false,
                  uploading: isIncomingP2p(m) ? !!m.uploading : false,
                  uploadProgress: m.uploadProgress,
                  id: isIncomingP2p(m) && (m.uploading || m.pending) ? m.id : message.id,
                  clientMsgId:
                    isIncomingP2p(m) && (m.uploading || m.pending)
                      ? m.clientMsgId
                      : message.clientMsgId,
                }
              : m
          ),
        };
      }
      return { ...prev, [String(message.conversationId)]: [...list, message] };
    });
    return message;
  }, [revealMessage]);

  const hydrateConversation = useCallback(
    async (conversationId: string) => {
      const uid = user?.id;
      if (!uid || !conversationId) return;
      const cached = ((await loadConvMessages(uid, conversationId)) as LocalMessage[]).map(
        revealMessage
      );
      if (!cached.length) return;
      for (const m of cached) {
        const tid = p2pTransferIdFromUrl(m.mediaUrl);
        if (tid && m.localUri) rememberP2pFile(tid, m.localUri);
      }
      setMessagesByConv(prev => {
        const existing = prev[conversationId] || [];
        const merged = mergeCachedWithMemory(cached, existing);
        if (existing.length && merged === existing) return prev;
        return { ...prev, [conversationId]: merged };
      });
    },
    [user, revealMessage]
  );

  const pullMessage = useCallback(
    async (messageId: string) => {
      const id = String(messageId || '').trim();
      if (!id) return;
      for (const list of Object.values(messagesRef.current)) {
        if (list.some(m => m.id === id)) return;
      }
      try {
        const raw = await api.getMessage(id);
        upsertIncoming(raw);
      } catch {
        // history catch-up still runs
      }
    },
    [upsertIncoming]
  );

  const ingestPrefetchedMessages = useCallback(async () => {
    if (!user || e2eStatus !== 'ready') return;
    let list: ChatMessage[] = [];
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const { takePrefetchedMessages } = require('../push/fcm') as {
        takePrefetchedMessages: () => Promise<ChatMessage[]>;
      };
      list = await takePrefetchedMessages();
    } catch {
      return;
    }
    if (!list.length) return;
    for (const raw of list) {
      if (!raw?.id || !raw.conversationId) continue;
      const convId = String(raw.conversationId);
      const already = (messagesRef.current[convId] || []).some(m => m.id === raw.id);
      const incoming = upsertIncoming(raw);
      if (already) continue;
      const fromOther = String(raw.senderId) !== String(user.id);
      setConversations(prev => {
        const existing = prev.find(c => c.id === convId);
        if (!existing) {
          refreshConversations().catch(() => {});
          return prev;
        }
        if (existing.lastMessage && String(existing.lastMessage.id) === String(incoming.id)) {
          return prev;
        }
        const existingTs = existing.lastMessageAt ? new Date(existing.lastMessageAt).getTime() : 0;
        const nextTs = incoming.createdAt ? new Date(incoming.createdAt).getTime() : 0;
        if (nextTs && existingTs && nextTs < existingTs) return prev;
        const bumpUnread = fromOther && activeConversationId.current !== convId ? 1 : 0;
        return [
          {
            ...existing,
            lastMessageAt: incoming.createdAt,
            lastMessage: {
              id: incoming.id,
              type: incoming.type,
              content: incoming.content,
              mediaUrl: incoming.mediaUrl,
              mediaName: incoming.mediaName,
              senderId: incoming.senderId,
              createdAt: incoming.createdAt,
              status: incoming.status,
            },
            unreadCount: (existing.unreadCount || 0) + bumpUnread,
          },
          ...prev.filter(c => c.id !== convId),
        ];
      });
    }
  }, [user, e2eStatus, upsertIncoming, refreshConversations]);

  useEffect(() => {
    if (!user || e2eStatus !== 'ready') return;
    void ingestPrefetchedMessages();
    const retry = setTimeout(() => {
      void ingestPrefetchedMessages();
    }, 1500);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') void ingestPrefetchedMessages();
    });
    return () => {
      clearTimeout(retry);
      sub.remove();
    };
  }, [user, e2eStatus, ingestPrefetchedMessages]);

  const applyStatus = useCallback((messageId: string, status: MessageStatus) => {
    rememberStatus(messageId, status);
    setMessagesByConv(prev => {
      let changed = false;
      const next: Record<string, LocalMessage[]> = {};
      for (const [convId, list] of Object.entries(prev)) {
        next[convId] = list.map(m => {
          if (m.id !== messageId && m.clientMsgId !== messageId) return m;
          if (STATUS_RANK[status] < STATUS_RANK[m.status || 'sent']) return m;
          changed = true;
          return { ...m, status, pending: false, failed: false };
        });
      }
      return changed ? next : prev;
    });
    setConversations(prev => {
      let touched = false;
      const mapped = prev.map(c => {
        if (
          c.lastMessage &&
          (String(c.lastMessage.id) === String(messageId) ||
            String((c.lastMessage as { clientMsgId?: string }).clientMsgId || '') ===
              String(messageId))
        ) {
          if (STATUS_RANK[status] < STATUS_RANK[c.lastMessage.status || 'sent']) return c;
          touched = true;
          return { ...c, lastMessage: { ...c.lastMessage, status } };
        }
        return c;
      });
      if (touched) return mapped;
      // Keep home ticks in sync even if lastMessage id raced behind the bubble id swap.
      for (const [convId, list] of Object.entries(messagesRef.current)) {
        const hit = list.find(m => m.id === messageId || m.clientMsgId === messageId);
        if (!hit) continue;
        return prev.map(c =>
          c.id === convId && c.lastMessage
            ? {
                ...c,
                lastMessage: {
                  ...c.lastMessage,
                  id: hit.id,
                  status:
                    STATUS_RANK[status] >= STATUS_RANK[c.lastMessage.status || 'sent']
                      ? status
                      : c.lastMessage.status,
                },
              }
            : c
        );
      }
      return prev;
    });
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsubMsg = onNewMessage(message => {
      const incoming = upsertIncoming(message);
      const convId = String(message.conversationId);
      if (user && incoming.mediaUrl && !p2pTransferIdFromUrl(incoming.mediaUrl)) {
        void cacheRemoteMedia(
          user.id,
          incoming.id,
          incoming.mediaUrl,
          incoming.mediaName || 'file',
          incoming.fileKey
        )
          .then(uri => {
            if (!uri) return;
            setMessagesByConv(prev => ({
              ...prev,
              [convId]: (prev[convId] || []).map(m =>
                m.id === incoming.id ? { ...m, localUri: m.localUri || uri } : m
              ),
            }));
          })
          .catch(() => {});
      }
      const fromOther = String(message.senderId) !== String(user.id);
      const otherUsername =
        conversationsRef.current.find(c => c.id === convId)?.otherUsername || 'Someone';
      setConversations(prev => {
        const existing = prev.find(c => c.id === convId);
        const lastMessage = {
          id: message.id,
          type: message.type,
          content: message.content,
          mediaUrl: message.mediaUrl,
          mediaName: message.mediaName,
          senderId: message.senderId,
          createdAt: message.createdAt,
          status: message.status,
        };
        const bumpUnread =
          fromOther && activeConversationId.current !== convId ? 1 : 0;
        if (!existing) {
          refreshConversations().catch(() => {});
          return prev;
        }
        return [
          {
            ...existing,
            lastMessageAt: message.createdAt,
            lastMessage,
            unreadCount: (existing.unreadCount || 0) + bumpUnread,
          },
          ...prev.filter(c => c.id !== convId),
        ];
      });
      if (fromOther && !p2pTransferIdFromUrl(message.mediaUrl)) {
        try {
          // eslint-disable-next-line @typescript-eslint/no-require-imports
          require('../push/fcm').notifyIncomingMessage({
            conversationId: convId,
            otherUsername,
            type: message.type,
            content: message.content,
            mediaName: message.mediaName,
            id: message.id,
          });
        } catch {
          // FCM is optional
        }
      }
      // Delivered as soon as this phone got the live message. Seen is only
      // from ChatScreen while that thread is actually on screen.
      if (fromOther && message.id) {
        if (!deliveredSent.current.has(message.id)) {
          deliveredSent.current.add(message.id);
          emitDelivered(message.id);
        }
      }
    });
    const unsubStatus = onMessageStatus(({ messageId, status }) => {
      applyStatus(messageId, status);
    });
    return () => {
      unsubMsg();
      unsubStatus();
    };
  }, [user, upsertIncoming, refreshConversations, applyStatus]);

  useEffect(() => {
    if (!user) {
      setReadingChat(null);
      setConversations([]);
      setMessagesByConv({});
      deliveredSent.current.clear();
      seenSent.current.clear();
    }
  }, [user]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      try {
        const list = await loadConversations(user.id);
        if (cancelled) return;
        if (list.length) {
          setConversations(prev => (prev.length ? prev : list));
        }
        const status = await getCacheStatus(user.id);
        if (!cancelled) setCacheStatus(status);
        for (const c of list) {
          const msgs = (await loadConvMessages(user.id, c.id)) as LocalMessage[];
          if (cancelled || !msgs.length) continue;
          for (const m of msgs) {
            const tid = p2pTransferIdFromUrl(m.mediaUrl);
            if (tid && m.localUri) rememberP2pFile(tid, m.localUri);
          }
          setMessagesByConv(prev => {
            const existing = prev[c.id] || [];
            const merged = mergeCachedWithMemory(msgs, existing);
            if (existing.length && merged === existing) return prev;
            return { ...prev, [c.id]: merged };
          });
          const preview = conversationPreviewFrom(msgs);
          if (preview.lastMessage) {
            setConversations(prev =>
              prev.map(conv => {
                if (conv.id !== c.id) return conv;
                if ((conv.lastMessageAt || '') >= (preview.lastMessageAt || '')) return conv;
                return { ...conv, ...preview };
              })
            );
          }
        }
      } catch {
        // Cache is optional; live socket/API path is unchanged.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!user || conversations.length === 0) return;
    const handle = setTimeout(() => {
      void saveConversations(user.id, conversations)
        .then(() => getCacheStatus(user.id))
        .then(setCacheStatus)
        .catch(() => {});
    }, 400);
    return () => clearTimeout(handle);
  }, [user, conversations]);

  useEffect(() => {
    if (!user) return;
    const handle = setTimeout(() => {
      for (const [id, list] of Object.entries(messagesByConv)) {
        void saveConvMessages(user.id, id, list).catch(() => {});
      }
    }, 400);
    return () => clearTimeout(handle);
  }, [user, messagesByConv]);

  const prefetchKey = conversations.slice(0, 3).map(c => c.id).join(',');
  useEffect(() => {
    if (!user || !prefetchKey) return;
    let cancelled = false;
    (async () => {
      for (const c of conversationsRef.current.slice(0, 3)) {
        if (cancelled) return;
        if (priorityChatId && c.id !== priorityChatId) continue;
        if ((messagesRef.current[c.id] || []).length >= 10) continue;
        try {
          const msgs = (await api.getMessages(c.id, { limit: 30 })).map(m =>
            revealMessage(withP2pLocal(normalizeMessage(m)))
          );
          if (cancelled) return;
          setMessagesByConv(prev => {
            const existing = prev[c.id] || [];
            const merged = mergeCachedWithMemory(msgs, existing);
            if (existing.length && merged === existing) return prev;
            return { ...prev, [c.id]: merged };
          });
          await saveConvMessages(user.id, c.id, msgs);
        } catch {
          // offline: keep whatever was hydrated from disk
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user, prefetchKey, revealMessage]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    const handle = setTimeout(() => {
      (async () => {
        try {
          const [friends, requests, blocks] = await Promise.all([
            api.getFriends(),
            api.getFriendRequests(),
            api.listBlocks(),
          ]);
          if (cancelled) return;
          await saveAccountCache(user.id, { friends, requests, blocks });
        } catch {
          // keep encrypted friends cache
        }
      })();
    }, 1500);
    return () => {
      cancelled = true;
      clearTimeout(handle);
    };
  }, [user]);

  const acknowledgeMessages = useCallback(
    (conversationId: string, messages: LocalMessage[]) => {
      if (!user) return;
      const others = messages.filter(
        m => !m.pending && !m.failed && m.id && String(m.senderId) !== String(user.id)
      );
      for (const m of others) {
        if (!deliveredSent.current.has(m.id)) {
          deliveredSent.current.add(m.id);
          emitDelivered(m.id);
        }
      }
      const unseenIds = others
        .filter(m => m.status !== 'seen' && !seenSent.current.has(m.id))
        .map(m => m.id);
      const reading = canMarkSeen(conversationId);
      if (reading) {
        setConversations(prev =>
          prev.map(c => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
        );
        emitConversationRead(conversationId);
      }
      if (!reading || getPrivacy().hideReadReceipts) return;
      for (const id of unseenIds) seenSent.current.add(id);
      if (unseenIds.length) {
        emitSeen({ messageIds: unseenIds, conversationId });
      }
      if (unseenIds.length) {
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            unseenIds.includes(m.id) ? { ...m, status: 'seen' as MessageStatus } : m
          ),
        }));
      }
    },
    [user]
  );

  const deliver = useCallback(
    async (
      conversationId: string,
      payload: Omit<SendMessagePayload, 'conversationId'> & { fileKey?: string | null }
    ) => {
      let theirKey = peerPublicKey(conversationId);
      if (!p2pTransferIdFromUrl(payload.mediaUrl) && !theirKey) {
        const uname = conversationsRef.current.find(c => c.id === conversationId)?.otherUsername;
        if (uname) {
          const remote = await api.getUserE2e(uname);
          theirKey = remote.publicKey || '';
          if (theirKey) {
            setConversations(prev =>
              prev.map(c => (c.id === conversationId ? { ...c, otherE2ePublicKey: theirKey } : c))
            );
          }
        }
      }
      const { fileKey, ...wire } = payload;
      const contentE2e = p2pTransferIdFromUrl(payload.mediaUrl)
        ? undefined
        : wrapE2e(conversationId, payload.content || null, payload.mediaUrl, theirKey, fileKey);
      const full: SendMessagePayload = {
        conversationId,
        ...wire,
        content: contentE2e ? null : payload.content,
        contentE2e,
        notifyPreview: pushPreview(payload.type, payload.content, payload.mediaName),
      };
      try {
        let saved: ChatMessage;
        if (isSocketConnected()) {
          try {
            saved = await sendMessage(full);
          } catch {
            // Socket ack can time out after the server already saved (idempotent clientMsgId).
            saved = await api.sendMessageRest(full);
          }
        } else {
          saved = await api.sendMessageRest(full);
        }
        const normalized = revealMessage(normalizeMessage(saved));
        const buffered = takeBufferedStatus(String(normalized.id));
        if (buffered && STATUS_RANK[buffered] > STATUS_RANK[normalized.status || 'sent']) {
          normalized.status = buffered;
        }
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === payload.clientMsgId
              ? {
                  ...normalized,
                  pending: false,
                  failed: false,
                  uploading: false,
                  localUri: m.localUri || null,
                  fileKey: normalized.fileKey || fileKey || m.fileKey,
                }
              : m
          ),
        }));
        setConversations(prev => {
          const existing = prev.find(c => c.id === conversationId);
          const lastMessage = {
            id: String(normalized.id),
            type: normalized.type,
            content: normalized.content,
            mediaUrl: normalized.mediaUrl,
            mediaName: normalized.mediaName,
            senderId: normalized.senderId,
            createdAt: normalized.createdAt,
            status: normalized.status,
          };
          if (!existing) {
            refreshConversations().catch(() => {});
            return prev;
          }
          return [
            {
              ...existing,
              lastMessageAt: normalized.createdAt,
              lastMessage,
              unreadCount: 0,
            },
            ...prev.filter(c => c.id !== conversationId),
          ];
        });
      } catch (err) {
        const offline = isOfflineError(err);
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === payload.clientMsgId
              ? {
                  ...m,
                  pending: offline,
                  failed: !offline,
                  uploading: false,
                }
              : m
          ),
        }));
        if (offline) return;
        throw err;
      }
    },
    [refreshConversations, wrapE2e, revealMessage]
  );

  const send = useCallback(
    async (conversationId: string, content: string, opts?: { replyTo?: ReplyTo | null }) => {
      if (!user) return;
      const clientMsgId = randomClientId();
      const replyTo = opts?.replyTo || null;
      const optimistic: LocalMessage = {
        id: clientMsgId,
        conversationId,
        senderId: user.id,
        type: 'text',
        content,
        mediaUrl: null,
        mediaName: null,
        mediaMimeType: null,
        status: 'sent',
        clientMsgId,
        createdAt: new Date().toISOString(),
        pending: true,
        replyTo,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await deliver(conversationId, { type: 'text', content, clientMsgId, replyTo });
    },
    [user, deliver]
  );

  const uploadAndDeliver = useCallback(
    async (
      conversationId: string,
      clientMsgId: string,
      media: LocalMediaInput,
      opts?: { replyTo?: ReplyTo | null }
    ) => {
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: (prev[conversationId] || []).map(m =>
          m.clientMsgId === clientMsgId
            ? { ...m, pending: true, failed: false, uploading: true }
            : m
        ),
      }));
      const encPath = `${CachesDirectoryPath || DocumentDirectoryPath || ''}/chapp-up-${clientMsgId}.encf`;
      try {
        const fileKey = await encryptFileForUpload(media.localUri, encPath);
        const uploaded = await api.uploadMedia(
          {
            uri: encPath.startsWith('file://') ? encPath : `file://${encPath}`,
            name: media.mediaName,
            type: media.mediaMimeType,
          },
          conversationId,
          ratio => {
            setMessagesByConv(prev => ({
              ...prev,
              [conversationId]: (prev[conversationId] || []).map(m =>
                m.clientMsgId === clientMsgId
                  ? { ...m, uploadProgress: Math.min(1, Math.max(0, ratio)), uploading: true, pending: true }
                  : m
              ),
            }));
          }
        );
        const type =
          (uploaded.mediaKind as MessageType) ||
          media.type ||
          (media.mediaMimeType.startsWith('video/')
            ? 'video'
            : media.mediaMimeType.startsWith('image/')
              ? 'image'
              : 'file');
        await deliver(conversationId, {
          type,
          content: null,
          mediaUrl: uploaded.mediaUrl,
          mediaName: uploaded.mediaName,
          mediaMimeType: uploaded.mediaMimeType,
          clientMsgId,
          fileKey,
          replyTo: opts?.replyTo || null,
        });
      } catch (err) {
        const offline = isOfflineError(err);
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === clientMsgId
              ? { ...m, pending: offline, failed: !offline, uploading: false }
              : m
          ),
        }));
        if (offline) return;
        throw err;
      } finally {
        await unlink(encPath).catch(() => {});
      }
    },
    [deliver]
  );

  const sendLocalMedia = useCallback(
    async (conversationId: string, media: LocalMediaInput, opts?: { replyTo?: ReplyTo | null }) => {
      if (!user) return;
      const clientMsgId = randomClientId();
      const replyTo = opts?.replyTo || null;
      let localUri = media.localUri;
      try {
        localUri = await stashChatMedia(user.id, clientMsgId, media.localUri, media.mediaName);
      } catch {
        localUri = media.localUri;
      }
      const optimistic: LocalMessage = {
        id: clientMsgId,
        conversationId,
        senderId: user.id,
        type: media.type,
        content: null,
        mediaUrl: null,
        mediaName: media.mediaName,
        mediaMimeType: media.mediaMimeType,
        status: 'sent',
        clientMsgId,
        createdAt: new Date().toISOString(),
        pending: true,
        uploading: true,
        localUri,
        replyTo,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await uploadAndDeliver(conversationId, clientMsgId, { ...media, localUri }, { replyTo });
    },
    [user, uploadAndDeliver]
  );

  const applyTransferProgress = useCallback(
    (p: { conversationId: string; transferId: string; sent: number; total: number }) => {
      const mediaUrl = p2pMediaUrl(p.transferId);
      const ratio = p.total > 0 ? Math.min(1, p.sent / p.total) : 0;
      setMessagesByConv(prev => {
        const list = prev[p.conversationId] || [];
        let changed = false;
        const next = list.map(m => {
          if (m.mediaUrl !== mediaUrl) return m;
          changed = true;
          return {
            ...m,
            uploading: true,
            pending: true,
            failed: false,
            failReason: null,
            uploadProgress: Math.max(m.uploadProgress || 0, ratio),
          };
        });
        return changed ? { ...prev, [p.conversationId]: next } : prev;
      });
    },
    []
  );

  const applyConversationPreview = useCallback((conversationId: string, list: LocalMessage[]) => {
    const preview = conversationPreviewFrom(list);
    setConversations(prev => {
      const existing = prev.find(c => c.id === conversationId);
      if (!existing) return prev;
      if (
        (existing.lastMessageAt || '') === (preview.lastMessageAt || '') &&
        String(existing.lastMessage?.id || '') === String(preview.lastMessage?.id || '')
      ) {
        return prev;
      }
      return prev.map(c => (c.id === conversationId ? { ...c, ...preview } : c));
    });
  }, []);

  const failActiveP2p = useCallback((reason?: string) => {
    const prev = messagesRef.current;
    let changed = false;
    const next: Record<string, LocalMessage[]> = {};
    for (const [id, list] of Object.entries(prev)) {
      const kept: LocalMessage[] = [];
      let convChanged = false;
      for (const m of list) {
        const inFlight =
          !!p2pTransferIdFromUrl(m.mediaUrl) && (m.uploading || m.pending) && !m.failed;
        if (!inFlight) {
          kept.push(m);
          continue;
        }
        convChanged = true;
        if (isIncomingP2p(m)) continue;
        kept.push({
          ...m,
          pending: false,
          failed: true,
          uploading: false,
          failReason: reason || 'Failed',
        });
      }
      next[id] = kept;
      if (convChanged) {
        changed = true;
        applyConversationPreview(id, kept);
      }
    }
    if (changed) setMessagesByConv(next);
  }, [applyConversationPreview]);

  const beginP2pReceive = useCallback(
    (info: {
      conversationId: string;
      transferId: string;
      fileName: string;
      mime: string;
      size: number;
      fromUserId: string;
    }) => {
      const mediaUrl = p2pMediaUrl(info.transferId);
      const type = mediaTypeFromMime(info.mime);
      setMessagesByConv(prev => {
        const list = prev[info.conversationId] || [];
        if (list.some(m => m.mediaUrl === mediaUrl)) return prev;
        const placeholder: LocalMessage = {
          id: `recv_${info.transferId}`,
          conversationId: info.conversationId,
          senderId: info.fromUserId,
          type,
          content: null,
          mediaUrl,
          mediaName: info.fileName,
          mediaMimeType: info.mime,
          status: 'delivered',
          clientMsgId: `recv_${info.transferId}`,
          createdAt: new Date().toISOString(),
          pending: true,
          uploading: true,
          uploadProgress: 0,
        };
        return { ...prev, [info.conversationId]: [...list, placeholder] };
      });
    },
    []
  );

  const sendDirectMedia = useCallback(
    async (
      conversationId: string,
      media: LocalMediaInput & { size: number },
      opts?: { replyTo?: ReplyTo | null }
    ) => {
      if (!user) return;
      const live = await waitUntilSocketConnected();
      if (!live) {
        throw new Error('Could not reach them. Stay in the app and try again.');
      }
      const transferId = `p2p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const clientMsgId = randomClientId();
      const mime = guessMime(media.mediaName, media.mediaMimeType);
      const type = mediaTypeFromMime(mime);
      const mediaUrl = p2pMediaUrl(transferId);
      const optimistic: LocalMessage = {
        id: clientMsgId,
        conversationId,
        senderId: user.id,
        type,
        content: null,
        mediaUrl,
        mediaName: media.mediaName,
        mediaMimeType: mime,
        status: 'sent',
        clientMsgId,
        createdAt: new Date().toISOString(),
        pending: true,
        uploading: false,
        uploadProgress: 0,
        localUri: media.localUri,
        replyTo: opts?.replyTo || null,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      applyConversationPreview(conversationId, [
        ...(messagesRef.current[conversationId] || []),
        optimistic,
      ]);
      try {
        await startP2pSend({
          conversationId,
          transferId,
          localUri: media.localUri,
          fileName: media.mediaName,
          mime: mime,
          size: media.size,
        });
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Failed';
        const nextList = (messagesRef.current[conversationId] || []).map(m =>
          m.clientMsgId === clientMsgId
            ? { ...m, pending: false, failed: true, uploading: false, failReason: reason }
            : m
        );
        setMessagesByConv(prev => ({ ...prev, [conversationId]: nextList }));
        applyConversationPreview(conversationId, nextList);
        if (reason === 'Cancelled' || reason === 'They declined' || /cancel/i.test(reason)) return;
      }
    },
    [user, applyConversationPreview]
  );

  const recordP2pFile = useCallback(
    async (info: {
      conversationId: string;
      transferId: string;
      fileName: string;
      mime: string;
      size: number;
      localUri: string;
      direction: 'send' | 'receive';
    }) => {
      let localUri = info.localUri;
      if (user) {
        try {
          localUri = await stashChatMedia(user.id, info.transferId, info.localUri, info.fileName);
        } catch {
          localUri = info.localUri;
        }
      }
      rememberP2pFile(info.transferId, localUri);
      const mediaUrl = p2pMediaUrl(info.transferId);
      const type = mediaTypeFromMime(info.mime);

      if (info.direction === 'receive') {
        markSavedToPhone({ id: `recv_${info.transferId}`, mediaUrl });
        setMessagesByConv(prev => {
          const list = prev[info.conversationId] || [];
          const patched = list.map(m =>
            m.mediaUrl === mediaUrl
              ? {
                  ...m,
                  localUri,
                  mediaName: info.fileName,
                  mediaMimeType: info.mime,
                  type,
                  uploading: false,
                  pending: false,
                  uploadProgress: 1,
                  failed: false,
                }
              : m
          );
          if (list.some(m => m.mediaUrl === mediaUrl)) {
            return { ...prev, [info.conversationId]: patched };
          }
          return prev;
        });
        return;
      }

      if (!user) return;
      const existing = (messagesRef.current[info.conversationId] || []).find(
        m => m.mediaUrl === mediaUrl
      );
      const clientMsgId = existing?.clientMsgId || randomClientId();
      if (!existing) {
        const optimistic: LocalMessage = {
          id: clientMsgId,
          conversationId: info.conversationId,
          senderId: user.id,
          type,
          content: null,
          mediaUrl,
          mediaName: info.fileName,
          mediaMimeType: info.mime,
          status: 'sent',
          clientMsgId,
          createdAt: new Date().toISOString(),
          pending: false,
          uploading: false,
          failed: false,
          uploadProgress: 1,
          localUri,
        };
        setMessagesByConv(prev => ({
          ...prev,
          [info.conversationId]: [...(prev[info.conversationId] || []), optimistic],
        }));
      } else {
        setMessagesByConv(prev => ({
          ...prev,
          [info.conversationId]: (prev[info.conversationId] || []).map(m =>
            m.mediaUrl === mediaUrl
              ? {
                  ...m,
                  localUri,
                  uploading: false,
                  pending: false,
                  failed: false,
                  uploadProgress: 1,
                }
              : m
          ),
        }));
      }
      applyConversationPreview(
        info.conversationId,
        (messagesRef.current[info.conversationId] || []).map(m =>
          m.mediaUrl === mediaUrl
            ? { ...m, localUri, uploading: false, pending: false, failed: false, uploadProgress: 1 }
            : m
        )
      );
    },
    [user, applyConversationPreview]
  );

  const retry = useCallback(
    async (conversationId: string, clientMsgId: string) => {
      const list = messagesRef.current[conversationId] || [];
      const msg = list.find(m => m.clientMsgId === clientMsgId);
      if (!msg) return;

      if (p2pTransferIdFromUrl(msg.mediaUrl)) {
        const incoming =
          String(msg.id).startsWith('recv_') ||
          String(msg.clientMsgId || '').startsWith('recv_') ||
          String(msg.senderId) !== String(user?.id);
        if (incoming || !msg.localUri) {
          setMessagesByConv(prev => ({
            ...prev,
            [conversationId]: (prev[conversationId] || []).filter(
              m => m.clientMsgId !== clientMsgId
            ),
          }));
          return;
        }
        const transferId = `p2p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
        const mediaUrl = p2pMediaUrl(transferId);
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === clientMsgId
              ? {
                  ...m,
                  mediaUrl,
                  pending: true,
                  failed: false,
                  failReason: null,
                  uploading: false,
                  uploadProgress: 0,
                }
              : m
          ),
        }));
        try {
          await startP2pSend({
            conversationId,
            transferId,
            localUri: msg.localUri,
            fileName: msg.mediaName || 'file',
            mime: guessMime(msg.mediaName, msg.mediaMimeType),
            size: 0,
          });
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Failed';
          setMessagesByConv(prev => ({
            ...prev,
            [conversationId]: (prev[conversationId] || []).map(m =>
              m.clientMsgId === clientMsgId
                ? {
                    ...m,
                    pending: false,
                    failed: true,
                    uploading: false,
                    failReason: /cancel/i.test(reason) ? reason : 'Failed',
                  }
                : m
            ),
          }));
        }
        return;
      }

      if (msg.localUri && (msg.type === 'image' || msg.type === 'file' || msg.type === 'video')) {
        await uploadAndDeliver(conversationId, clientMsgId, {
          type: msg.type,
          localUri: msg.localUri,
          mediaName: msg.mediaName || 'file',
          mediaMimeType: msg.mediaMimeType || 'application/octet-stream',
        }, { replyTo: msg.replyTo || null });
        return;
      }

      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: (prev[conversationId] || []).map(m =>
          m.clientMsgId === clientMsgId ? { ...m, pending: true, failed: false } : m
        ),
      }));
      await deliver(conversationId, {
        type: (msg.type || 'text') as MessageType,
        content: msg.content,
        mediaUrl: msg.mediaUrl,
        mediaName: msg.mediaName,
        mediaMimeType: msg.mediaMimeType,
        clientMsgId,
        replyTo: msg.replyTo || null,
      });
    },
    [deliver, uploadAndDeliver, user]
  );

  useEffect(() => {
    if (!user) return;
    const retryPending = () => {
      api.markInboxDelivered().catch(() => {});
      refreshConversations().catch(() => {});
      const byConv = messagesRef.current;
      for (const [convId, list] of Object.entries(byConv)) {
        for (const m of list) {
          if (!m.clientMsgId || m.uploading) continue;
          if (!m.pending && !m.failed) continue;
          if (p2pTransferIdFromUrl(m.mediaUrl)) continue;
          void retry(convId, m.clientMsgId).catch(() => {});
        }
      }
    };
    const unsub = onSocketConnect(retryPending);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') retryPending();
      if (state !== 'active' && user) {
        void saveConversations(user.id, conversationsRef.current).catch(() => {});
        for (const [id, list] of Object.entries(messagesRef.current)) {
          void saveConvMessages(user.id, id, list).catch(() => {});
        }
      }
    });
    return () => {
      unsub();
      sub.remove();
    };
  }, [user, retry, refreshConversations]);

  const messagesFor = useCallback(
    (conversationId: string) => messagesByConv[conversationId] || [],
    [messagesByConv]
  );

  const editMessage = useCallback(async (conversationId: string, messageId: string, content: string) => {
    const current = (messagesRef.current[conversationId] || []).find(m => m.id === messageId);
    const contentE2e = wrapE2e(
      conversationId,
      content,
      current?.mediaUrl || null,
      undefined,
      current?.fileKey
    );
    const updated = revealMessage(
      normalizeMessage(await api.editMessage(messageId, content, contentE2e))
    );
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: (prev[conversationId] || []).map(m =>
        m.id === messageId ? { ...m, ...updated, content } : m
      ),
    }));
  }, [revealMessage, wrapE2e]);

  const deleteMessage = useCallback(
    async (conversationId: string, messageId: string, scope: DeleteMessageScope = 'me') => {
      const result = await api.deleteMessage(messageId, scope);
      if ('hidden' in result && result.hidden) {
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).filter(m => m.id !== messageId),
        }));
        return;
      }
      const updated = normalizeMessage(result as ChatMessage);
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: (prev[conversationId] || []).map(m =>
          m.id === messageId ? { ...m, ...updated } : m
        ),
      }));
    },
    []
  );

  const hideMessages = useCallback(async (conversationId: string, messageIds: string[]) => {
    if (messageIds.length === 0) return;
    const list = messagesRef.current[conversationId] || [];
    const serverIds = list
      .filter(
        m =>
          messageIds.includes(m.id) &&
          !p2pTransferIdFromUrl(m.mediaUrl) &&
          !String(m.id).startsWith('c_') &&
          !String(m.id).startsWith('recv_')
      )
      .map(m => m.id);
    if (serverIds.length) {
      await api.hideMessages(serverIds);
    }
    const kept = (messagesRef.current[conversationId] || []).filter(m => !messageIds.includes(m.id));
    setMessagesByConv(prev => ({ ...prev, [conversationId]: kept }));
    applyConversationPreview(conversationId, kept);
  }, [applyConversationPreview]);

  const clearConversation = useCallback(async (conversationId: string) => {
    const nextMessages = { ...messagesRef.current, [conversationId]: [] };
    messagesRef.current = nextMessages;
    setMessagesByConv(nextMessages);
    applyConversationPreview(conversationId, []);
    await api.clearConversation(conversationId);
    if (user) void clearConvMessages(user.id, conversationId).catch(() => {});
    refreshConversations().catch(() => {});
  }, [applyConversationPreview, refreshConversations, user]);

  const deleteConversations = useCallback(async (conversationIds: string[]) => {
    const ids = conversationIds.filter(Boolean);
    if (ids.length === 0) return;
    await Promise.all(ids.map(id => api.hideConversation(id)));
    const remaining = conversationsRef.current.filter(c => !ids.includes(c.id));
    setConversations(remaining);
    setMessagesByConv(prev => {
      const next = { ...prev };
      for (const id of ids) delete next[id];
      return next;
    });
    if (user) {
      for (const id of ids) {
        void clearConvMessages(user.id, id).catch(() => {});
      }
      void saveConversations(user.id, remaining).catch(() => {});
    }
  }, [user]);

  const openConversationWith = useCallback(
    async (username: string) => {
      const putInInbox = (summary: ConversationSummary) => {
        setConversations(prev => {
          const exists = prev.some(c => c.id === summary.id);
          const next = exists
            ? prev.map(c => (c.id === summary.id ? { ...c, ...summary } : c))
            : [summary, ...prev];
          if (user) void saveConversations(user.id, next).catch(() => {});
          return next;
        });
      };

      const matchName = (c: ConversationSummary) =>
        (c.otherUsername || '').toLowerCase() === username.trim().toLowerCase();

      try {
        const summary = await api.openConversationWith(username);
        putInInbox(summary);
        return summary;
      } catch (err) {
        const local = conversationsRef.current.find(matchName);
        if (local) {
          putInInbox(local);
          return local;
        }
        try {
          const list = await api.getConversations();
          const found = list.find(matchName);
          if (found) {
            putInInbox(found);
            return found;
          }
        } catch {
          // keep the original error
        }
        throw err;
      }
    },
    [user]
  );

  const value = useMemo(
    () => ({
      conversations,
      cacheStatus,
      refreshConversations,
      messagesFor,
      loadMessages,
      hydrateConversation,
      pullMessage,
      ingestPrefetchedMessages,
      loadOlderMessages,
      send,
      sendLocalMedia,
      sendDirectMedia,
      recordP2pFile,
      beginP2pReceive,
      applyTransferProgress,
      failActiveP2p,
      setActiveConversation,
      retry,
      acknowledgeMessages,
      editMessage,
      deleteMessage,
      hideMessages,
      clearConversation,
      deleteConversations,
      openConversationWith,
    }),
    [
      conversations,
      cacheStatus,
      refreshConversations,
      messagesFor,
      loadMessages,
      hydrateConversation,
      pullMessage,
      ingestPrefetchedMessages,
      loadOlderMessages,
      send,
      sendLocalMedia,
      sendDirectMedia,
      recordP2pFile,
      beginP2pReceive,
      applyTransferProgress,
      failActiveP2p,
      setActiveConversation,
      retry,
      acknowledgeMessages,
      editMessage,
      deleteMessage,
      hideMessages,
      clearConversation,
      deleteConversations,
      openConversationWith,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used inside ChatProvider');
  return ctx;
}
