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
  QuotedReply,
  SendMessagePayload,
} from '../api/endpoints';
import {
  isSocketConnected,
  waitUntilSocketConnected,
  markDelivered,
  markSeen,
  onMessageStatus,
  onMessagingUpdated,
  onNewMessage,
  onSocketConnect,
  sendMessage,
} from '../socket';
import { useSession } from './SessionContext';
import { useE2e } from '../e2e/E2eContext';
import { unwrapStoredText } from '../e2e/box';
import { getP2pLocalUri, rememberP2pFile, startP2pSend } from '../p2p/engine';
import { isIncomingP2p, p2pMediaUrl, p2pTransferIdFromUrl } from '../p2p/types';
import { CachesDirectoryPath, DocumentDirectoryPath, unlink } from '@dr.pogodin/react-native-fs';
import { encryptFileForUpload } from '../e2e/fileBytes';
import { markSavedToPhone, guessMime } from '../media/saveToDevice';
import { canMarkSeen, setReadingChat } from '../chat/visibility';
import { hydrateMessagingCache, replaceMessagingCacheFromDb, writeGateFromDb, getCachedGate, composerNoticeFor } from '../chat/messagingGate';
import { getPrivacy } from '../privacy';
import {
  cacheRemoteMedia,
  clearConvMessages,
  getCacheStatus,
  isOfflineError,
  loadConvMessages,
  loadConversations,
  loadAccountCache,
  saveConvMessages,
  saveConversations,
  stashChatMedia,
  type CacheStatus,
} from '../offline/localDb';

export type LocalMessage = ChatMessage & {
  pending?: boolean;
  failed?: boolean;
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
  ingestIncomingMessage: (raw: ChatMessage) => void;
  pullMessage: (messageId: string) => Promise<void>;
  loadOlderMessages: (conversationId: string) => Promise<boolean>;
  send: (conversationId: string, content: string, opts?: { replyTo?: QuotedReply | null }) => Promise<void>;
  sendLocalMedia: (
    conversationId: string,
    media: LocalMediaInput,
    opts?: { replyTo?: QuotedReply | null }
  ) => Promise<void>;
  sendDirectMedia: (conversationId: string, media: LocalMediaInput & { size: number }) => Promise<void>;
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
  failActiveP2p: () => void;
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

function isServerMessageId(id: string) {
  return /^[a-f0-9]{24}$/i.test(String(id || ''));
}

function sortMessages(list: LocalMessage[]) {
  return [...list].sort((a, b) => {
    const ta = new Date(a.createdAt).getTime();
    const tb = new Date(b.createdAt).getTime();
    if (ta !== tb) return ta - tb;
    return String(a.id).localeCompare(String(b.id));
  });
}

function mediaTypeFromMime(mime: string): MessageType {
  const kind = String(mime || '').toLowerCase();
  if (kind.startsWith('video/')) return 'video';
  if (kind.startsWith('image/')) return 'image';
  return 'file';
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

function mergeConversationList(
  prev: ConversationSummary[],
  list: ConversationSummary[],
  userId: string,
  activeId: string | null
): ConversationSummary[] {
  return list.map(c => {
    const local = prev.find(p => p.id === c.id);
    let next = c;
    if (activeId && c.id === activeId) next = { ...next, unreadCount: 0 };
    else if (local && (local.unreadCount || 0) === 0 && (c.unreadCount || 0) > 0) {
      const lastMine =
        local.lastMessage &&
        String(local.lastMessage.senderId) === String(userId) &&
        c.lastMessage &&
        String(c.lastMessage.id) === String(local.lastMessage.id);
      if (lastMine) next = { ...next, unreadCount: 0 };
    }
    if (
      local?.lastMessage &&
      p2pTransferIdFromUrl(local.lastMessage.mediaUrl) &&
      (local.lastMessageAt || '') >= (c.lastMessageAt || '')
    ) {
      next = {
        ...next,
        lastMessage: local.lastMessage,
        lastMessageAt: local.lastMessageAt,
      };
    } else if (
      local?.lastMessage?.content &&
      next.lastMessage &&
      String(next.lastMessage.id) === String(local.lastMessage.id) &&
      !next.lastMessage.content
    ) {
      next = {
        ...next,
        lastMessage: { ...next.lastMessage, content: local.lastMessage.content },
      };
    }
    return next;
  });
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
        content: unwrapStoredText(plain.text),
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
      activeConversationId.current
    ).map(c => {
      const lm = c.lastMessage;
      if (!lm?.e2e) return c;
      const plain = decryptChat(lm.e2e, String(lm.senderId) === String(user.id));
      if (!plain) return c;
      return { ...c, lastMessage: { ...lm, content: unwrapStoredText(plain.text) } };
    });
    setConversations(next);
    void saveConversations(user.id, next)
      .then(() => getCacheStatus(user.id))
      .then(setCacheStatus)
      .catch(() => {});
  }, [user, decryptChat]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const uid = user?.id;
    let cached: LocalMessage[] = [];
    if (uid) {
      cached = ((await loadConvMessages(uid, conversationId)) as LocalMessage[]).map(revealMessage);
      for (const m of cached) {
        const tid = p2pTransferIdFromUrl(m.mediaUrl);
        if (tid && m.localUri) rememberP2pFile(tid, m.localUri);
      }
      if (cached.length && !(messagesRef.current[conversationId] || []).length) {
        setMessagesByConv(prev => ({ ...prev, [conversationId]: cached }));
      }
    }
    const liveNow = messagesRef.current[conversationId] || cached;
    if (liveNow.some(m => m.uploading && p2pTransferIdFromUrl(m.mediaUrl))) {
      return;
    }
    try {
      const msgs = (await api.getMessages(conversationId, { limit: 40 })).map(m =>
        revealMessage(withP2pLocal(normalizeMessage(m)))
      );
      setMessagesByConv(prev => {
        const existing = prev[conversationId]?.length ? prev[conversationId] : cached;
        const pendingLocal = existing.filter(m => m.pending || m.failed);
        const existingById = new Map(existing.map(m => [m.id, m]));
        const tickRank = { sent: 0, delivered: 1, seen: 2 } as const;
        const merged = msgs.map(m => {
          const prior = existingById.get(m.id);
          const localUri = prior?.localUri || m.localUri;
          const status =
            prior && tickRank[prior.status || 'sent'] > tickRank[m.status || 'sent']
              ? prior.status
              : m.status;
          if (prior?.mediaUrl && m.mediaUrl && prior.mediaUrl !== m.mediaUrl) {
            return { ...m, mediaUrl: prior.mediaUrl, localUri, status };
          }
          return localUri ? { ...m, localUri, status } : { ...m, status };
        });
        for (const local of existing) {
          const already = merged.some(
            m =>
              m.id === local.id ||
              (m.clientMsgId && local.clientMsgId && m.clientMsgId === local.clientMsgId) ||
              (!!local.mediaUrl && m.mediaUrl === local.mediaUrl)
          );
          if (!already) merged.push(local);
        }
        for (const local of pendingLocal) {
          if (!merged.some(m => m.clientMsgId && m.clientMsgId === local.clientMsgId)) {
            merged.push(local);
          }
        }
        return { ...prev, [conversationId]: sortMessages(merged) };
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
    setMessagesByConv(prev => {
      const list = prev[String(message.conversationId)] || [];
      if (list.some(m => m.id === message.id)) return prev;
      if (message.clientMsgId && list.some(m => m.clientMsgId === message.clientMsgId)) {
        return {
          ...prev,
          [String(message.conversationId)]: list.map(m =>
            m.clientMsgId === message.clientMsgId
              ? { ...message, pending: false, failed: false, uploading: false, localUri: m.localUri }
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
                  pending: m.uploading || m.pending ? true : false,
                  failed: false,
                  uploading: !!m.uploading,
                  uploadProgress: m.uploadProgress,
                  id: isIncomingP2p(m) && (m.uploading || m.pending) ? m.id : message.id,
                  clientMsgId:
                    isIncomingP2p(m) && (m.uploading || m.pending) ? m.clientMsgId : message.clientMsgId,
                }
              : m
          ),
        };
      }
      return { ...prev, [String(message.conversationId)]: [...list, message] };
    });
    return message;
  }, [revealMessage]);

  const ingestIncomingMessage = useCallback(
    (raw: ChatMessage) => {
      upsertIncoming(raw);
    },
    [upsertIncoming]
  );

  const pullMessage = useCallback(
    async (messageId: string) => {
      const id = String(messageId || '').trim();
      if (!id) return;
      try {
        upsertIncoming(await api.getMessage(id));
      } catch {
        // notification open still falls through to loadMessages
      }
    },
    [upsertIncoming]
  );

  const applyStatus = useCallback((messageId: string, status: MessageStatus) => {
    // Receipts-off only blocks NEW seen upgrades. Existing blue ticks stay.
    if (status === 'seen' && getPrivacy().hideReadReceipts) return;
    setMessagesByConv(prev => {
      let changed = false;
      const next: Record<string, LocalMessage[]> = {};
      for (const [convId, list] of Object.entries(prev)) {
        next[convId] = list.map(m => {
          if (m.id !== messageId) return m;
          const rank = { sent: 0, delivered: 1, seen: 2 } as const;
          if (rank[status] < rank[m.status || 'sent']) return m;
          changed = true;
          return { ...m, status };
        });
      }
      return changed ? next : prev;
    });
    setConversations(prev =>
      prev.map(c => {
        if (!c.lastMessage || String(c.lastMessage.id) !== String(messageId)) return c;
        const rank = { sent: 0, delivered: 1, seen: 2 } as const;
        const current = c.lastMessage.status || 'sent';
        if (rank[status] < rank[current]) return c;
        return { ...c, lastMessage: { ...c.lastMessage, status } };
      })
    );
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
          id: incoming.id,
          type: incoming.type,
          content: incoming.content,
          e2e: incoming.e2e,
          mediaUrl: incoming.mediaUrl,
          mediaName: incoming.mediaName,
          senderId: incoming.senderId,
          createdAt: incoming.createdAt,
          status: incoming.status,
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
            lastMessageAt: incoming.createdAt,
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
            if ((prev[c.id] || []).length) return prev;
            return { ...prev, [c.id]: msgs };
          });
          const last = msgs[msgs.length - 1];
          if (last) {
            setConversations(prev =>
              prev.map(conv => {
                if (conv.id !== c.id) return conv;
                if ((conv.lastMessageAt || '') >= (last.createdAt || '')) return conv;
                return {
                  ...conv,
                  lastMessageAt: last.createdAt,
                  lastMessage: {
                    id: last.id,
                    type: last.type,
                    content: last.content,
                    mediaUrl: last.mediaUrl,
                    mediaName: last.mediaName,
                    senderId: last.senderId,
                    createdAt: last.createdAt,
                    status: last.status,
                  },
                };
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

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    (async () => {
      const cached = await loadAccountCache(user.id);
      if (cancelled) return;
      if (cached) hydrateMessagingCache(user.id, cached);
      await new Promise(resolve => setTimeout(resolve, 2500));
      if (cancelled) return;
      try {
        const snapshot = await api.getMessagingSnapshot();
        if (cancelled) return;
        await replaceMessagingCacheFromDb(user.id, snapshot.gates);
      } catch {
        // keep encrypted friends cache
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  useEffect(() => {
    if (!user) return undefined;
    return onMessagingUpdated(status => {
      void writeGateFromDb(user.id, status);
    });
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
      if (!canMarkSeen(conversationId)) return;
      for (const id of unseenIds) seenSent.current.add(id);
      if (unseenIds.length) {
        emitSeen({ messageIds: unseenIds, conversationId });
      }
      if (unseenIds.length && !getPrivacy().hideReadReceipts) {
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            unseenIds.includes(m.id) ? { ...m, status: 'seen' as MessageStatus } : m
          ),
        }));
      }
      setConversations(prev =>
        prev.map(c => (c.id === conversationId ? { ...c, unreadCount: 0 } : c))
      );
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
      };
      try {
        const saved = isSocketConnected()
          ? await sendMessage(full)
          : await api.sendMessageRest(full);
        const normalized = revealMessage(normalizeMessage(saved));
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

  const ensureCanMessagePeer = useCallback(
    async (conversationId: string) => {
      const uname = conversationsRef.current.find(c => c.id === conversationId)?.otherUsername;
      if (!user || !uname) return;
      const gate = getCachedGate(user.id, uname);
      if (gate && !gate.canMessage) {
        throw new Error(composerNoticeFor(gate) || "You can't message this person.");
      }
    },
    [user]
  );

  const send = useCallback(
    async (conversationId: string, content: string, opts?: { replyTo?: QuotedReply | null }) => {
      if (!user) return;
      await ensureCanMessagePeer(conversationId);
      const clientMsgId = randomClientId();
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
        replyTo: opts?.replyTo || null,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await deliver(conversationId, {
        type: 'text',
        content,
        clientMsgId,
        replyTo: opts?.replyTo || null,
        notifyPreview: content,
      });
    },
    [user, deliver, ensureCanMessagePeer]
  );

  const uploadAndDeliver = useCallback(
    async (conversationId: string, clientMsgId: string, media: LocalMediaInput) => {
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
          replyTo: (messagesRef.current[conversationId] || []).find(m => m.clientMsgId === clientMsgId)
            ?.replyTo,
          notifyPreview:
            type === 'image' ? 'Photo' : type === 'video' ? 'Video' : uploaded.mediaName || 'File',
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
    async (conversationId: string, media: LocalMediaInput, opts?: { replyTo?: QuotedReply | null }) => {
      if (!user) return;
      await ensureCanMessagePeer(conversationId);
      const clientMsgId = randomClientId();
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
        replyTo: opts?.replyTo || null,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await uploadAndDeliver(conversationId, clientMsgId, { ...media, localUri });
    },
    [user, uploadAndDeliver, ensureCanMessagePeer]
  );

  const applyTransferProgress = useCallback(
    (p: { conversationId: string; transferId: string; sent: number; total: number }) => {
      const mediaUrl = p2pMediaUrl(p.transferId);
      const ratio = p.total > 0 ? Math.min(1, p.sent / p.total) : 0;
      setMessagesByConv(prev => ({
        ...prev,
        [p.conversationId]: (prev[p.conversationId] || []).map(m =>
          m.mediaUrl === mediaUrl
            ? { ...m, uploading: true, pending: true, uploadProgress: ratio, failed: false }
            : m
        ),
      }));
    },
    []
  );

  const failActiveP2p = useCallback(() => {
    setMessagesByConv(prev => {
      let changed = false;
      const next: typeof prev = {};
      for (const [id, list] of Object.entries(prev)) {
        const kept: LocalMessage[] = [];
        for (const m of list) {
          if (!m.uploading || !p2pTransferIdFromUrl(m.mediaUrl)) {
            kept.push(m);
            continue;
          }
          changed = true;
          const incoming =
            String(m.id).startsWith('recv_') || String(m.clientMsgId || '').startsWith('recv_');
          if (incoming) continue;
          kept.push({ ...m, pending: false, failed: true, uploading: false });
        }
        next[id] = kept;
      }
      return changed ? next : prev;
    });
  }, []);

  const beginP2pReceive = useCallback(
    (info: {
      conversationId: string;
      transferId: string;
      fileName: string;
      mime: string;
      size: number;
      fromUserId: string;
    }) => {
      if (user && String(info.fromUserId) === String(user.id)) return;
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
    [user]
  );

  const sendDirectMedia = useCallback(
    async (conversationId: string, media: LocalMediaInput & { size: number }) => {
      if (!user) return;
      await ensureCanMessagePeer(conversationId);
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
        uploading: true,
        uploadProgress: 0,
        localUri: media.localUri,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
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
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === clientMsgId
              ? { ...m, pending: false, failed: true, uploading: false }
              : m
          ),
        }));
        throw err;
      }
    },
    [user, ensureCanMessagePeer]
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
    },
    [user]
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
        await ensureCanMessagePeer(conversationId);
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
                  uploading: true,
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
          setMessagesByConv(prev => ({
            ...prev,
            [conversationId]: (prev[conversationId] || []).map(m =>
              m.clientMsgId === clientMsgId
                ? { ...m, pending: false, failed: true, uploading: false }
                : m
            ),
          }));
          throw err;
        }
        return;
      }

      if (msg.localUri && (msg.type === 'image' || msg.type === 'file' || msg.type === 'video')) {
        await ensureCanMessagePeer(conversationId);
        await uploadAndDeliver(conversationId, clientMsgId, {
          type: msg.type,
          localUri: msg.localUri,
          mediaName: msg.mediaName || 'file',
          mediaMimeType: msg.mediaMimeType || 'application/octet-stream',
        });
        return;
      }

      await ensureCanMessagePeer(conversationId);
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
        notifyPreview:
          msg.type === 'image'
            ? 'Photo'
            : msg.type === 'video'
            ? 'Video'
            : msg.type === 'file'
            ? msg.mediaName || 'File'
            : msg.content || 'Message',
      });
    },
    [deliver, uploadAndDeliver, user, ensureCanMessagePeer]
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
    const remoteIds = messageIds.filter(isServerMessageId);
    if (remoteIds.length) {
      await api.hideMessages(remoteIds);
    }
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: (prev[conversationId] || []).filter(m => !messageIds.includes(m.id)),
    }));
  }, []);

  const clearConversation = useCallback(async (conversationId: string) => {
    await api.clearConversation(conversationId);
    setMessagesByConv(prev => ({ ...prev, [conversationId]: [] }));
    if (user) void clearConvMessages(user.id, conversationId).catch(() => {});
    refreshConversations().catch(() => {});
  }, [refreshConversations, user]);

  const deleteConversations = useCallback(async (conversationIds: string[]) => {
    const ids = conversationIds.filter(Boolean);
    if (ids.length === 0) return;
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
    void Promise.all(ids.map(id => api.hideConversation(id).catch(() => {})));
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
      ingestIncomingMessage,
      pullMessage,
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
      ingestIncomingMessage,
      pullMessage,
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
