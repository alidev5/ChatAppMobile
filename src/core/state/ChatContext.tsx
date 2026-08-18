import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  api,
  ChatMessage,
  ConversationSummary,
  DeleteMessageScope,
  MessageStatus,
  MessageType,
  SendMessagePayload,
} from '../api/endpoints';
import {
  isSocketConnected,
  markDelivered,
  markSeen,
  onMessageStatus,
  onNewMessage,
  onSocketConnect,
  sendMessage,
} from '../socket';
import { useSession } from './SessionContext';
import { getP2pLocalUri, rememberP2pFile, startP2pSend } from '../p2p/engine';
import { p2pMediaUrl, p2pTransferIdFromUrl } from '../p2p/types';
import { markSavedToPhone } from '../media/saveToDevice';

export type LocalMessage = ChatMessage & {
  pending?: boolean;
  failed?: boolean;
  localUri?: string | null;
  uploading?: boolean;
  uploadProgress?: number;
};

type LocalMediaInput = {
  type: 'image' | 'file' | 'video';
  localUri: string;
  mediaName: string;
  mediaMimeType: string;
};

type ChatContextValue = {
  conversations: ConversationSummary[];
  refreshConversations: () => Promise<void>;
  messagesFor: (conversationId: string) => LocalMessage[];
  loadMessages: (conversationId: string) => Promise<void>;
  loadOlderMessages: (conversationId: string) => Promise<boolean>;
  send: (conversationId: string, content: string) => Promise<void>;
  sendLocalMedia: (conversationId: string, media: LocalMediaInput) => Promise<void>;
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
  };
}

function withP2pLocal(message: ChatMessage): LocalMessage {
  const transferId = p2pTransferIdFromUrl(message.mediaUrl);
  const localUri = getP2pLocalUri(transferId) || undefined;
  return localUri ? { ...message, localUri } : { ...message };
}

function mediaTypeFromMime(mime: string): MessageType {
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('image/')) return 'image';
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

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user } = useSession();
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [messagesByConv, setMessagesByConv] = useState<Record<string, LocalMessage[]>>({});
  const messagesRef = useRef(messagesByConv);
  messagesRef.current = messagesByConv;
  const deliveredSent = useRef(new Set<string>());
  const seenSent = useRef(new Set<string>());
  const activeConversationId = useRef<string | null>(null);

  const setActiveConversation = useCallback((conversationId: string | null) => {
    activeConversationId.current = conversationId;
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
    const list = await api.getConversations();
    setConversations(prev => {
      const active = activeConversationId.current;
      return list.map(c => {
        if (active && c.id === active) return { ...c, unreadCount: 0 };
        const local = prev.find(p => p.id === c.id);
        if (local && (local.unreadCount || 0) === 0 && (c.unreadCount || 0) > 0) {
          const lastMine =
            local.lastMessage &&
            String(local.lastMessage.senderId) === String(user.id) &&
            c.lastMessage &&
            String(c.lastMessage.id) === String(local.lastMessage.id);
          if (lastMine) return { ...c, unreadCount: 0 };
        }
        return c;
      });
    });
  }, [user]);

  const loadMessages = useCallback(async (conversationId: string) => {
    const msgs = (await api.getMessages(conversationId, { limit: 40 })).map(m =>
      withP2pLocal(normalizeMessage(m))
    );
    setMessagesByConv(prev => {
      const existing = prev[conversationId] || [];
      const pendingLocal = existing.filter(m => m.pending || m.failed);
      const existingById = new Map(existing.map(m => [m.id, m]));
      // Merge server statuses onto local list; keep pending/failed locals.
      // Keep the previously seen mediaUrl for a message: presigned URLs vary
      // per request and swapping them makes images flicker/re-download.
      const merged = msgs.map(m => {
        const prior = existingById.get(m.id);
        if (prior?.mediaUrl && m.mediaUrl && prior.mediaUrl !== m.mediaUrl) {
          return { ...m, mediaUrl: prior.mediaUrl };
        }
        return { ...m };
      });
      for (const local of pendingLocal) {
        if (!merged.some(m => m.clientMsgId && m.clientMsgId === local.clientMsgId)) {
          merged.push(local);
        }
      }
      return { ...prev, [conversationId]: merged };
    });
  }, []);

  const loadOlderMessages = useCallback(async (conversationId: string) => {
    const current = messagesRef.current[conversationId] || [];
    const oldest = current.find(m => !m.pending && !m.failed);
    if (!oldest) return false;
    const older = (
      await api.getMessages(conversationId, {
        before: oldest.createdAt,
        limit: 40,
      })
    ).map(m => withP2pLocal(normalizeMessage(m)));
    if (older.length === 0) return false;
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: [...older, ...(prev[conversationId] || [])],
    }));
    return true;
  }, []);

  const upsertIncoming = useCallback((raw: ChatMessage) => {
    const message = withP2pLocal(normalizeMessage(raw));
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
              ? { ...message, pending: false, failed: false, uploading: false, localUri: m.localUri }
              : m
          ),
        };
      }
      return { ...prev, [String(message.conversationId)]: [...list, message] };
    });
  }, []);

  const applyStatus = useCallback((messageId: string, status: MessageStatus) => {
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
      prev.map(c =>
        c.lastMessage && String(c.lastMessage.id) === String(messageId)
          ? { ...c, lastMessage: { ...c.lastMessage, status } }
          : c
      )
    );
  }, []);

  useEffect(() => {
    if (!user) return;
    const unsubMsg = onNewMessage(message => {
      upsertIncoming(message);
      const convId = String(message.conversationId);
      const fromOther = String(message.senderId) !== String(user.id);
      let otherUsername = 'Chat';
      setConversations(prev => {
        const existing = prev.find(c => c.id === convId);
        if (existing?.otherUsername) otherUsername = existing.otherUsername;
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
      if (fromOther) {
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
      setConversations([]);
      setMessagesByConv({});
      deliveredSent.current.clear();
      seenSent.current.clear();
    }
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
      for (const id of unseenIds) seenSent.current.add(id);
      emitSeen({ conversationId });
      if (unseenIds.length) {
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
    async (conversationId: string, payload: Omit<SendMessagePayload, 'conversationId'>) => {
      const full: SendMessagePayload = { conversationId, ...payload };
      try {
        const saved = isSocketConnected()
          ? await sendMessage(full)
          : await api.sendMessageRest(full);
        const normalized = normalizeMessage(saved);
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === payload.clientMsgId
              ? {
                  ...normalized,
                  pending: false,
                  failed: false,
                  uploading: false,
                  localUri: p2pTransferIdFromUrl(normalized.mediaUrl) ? m.localUri : null,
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
        const msg = err instanceof Error ? err.message : String(err || '');
        const offline = /network|timeout|not connected|failed to fetch|internet/i.test(msg);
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
        throw err;
      }
    },
    [refreshConversations]
  );

  const send = useCallback(
    async (conversationId: string, content: string) => {
      if (!user) return;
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
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await deliver(conversationId, { type: 'text', content, clientMsgId });
    },
    [user, deliver]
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
      try {
        const uploaded = await api.uploadMedia(
          {
            uri: media.localUri,
            name: media.mediaName,
            type: media.mediaMimeType,
          },
          conversationId,
          ratio => {
            setMessagesByConv(prev => ({
              ...prev,
              [conversationId]: (prev[conversationId] || []).map(m =>
                m.clientMsgId === clientMsgId
                  ? { ...m, uploadProgress: ratio, uploading: true, pending: true }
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
    [deliver]
  );

  const sendLocalMedia = useCallback(
    async (conversationId: string, media: LocalMediaInput) => {
      if (!user) return;
      const clientMsgId = randomClientId();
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
        localUri: media.localUri,
      };
      setMessagesByConv(prev => ({
        ...prev,
        [conversationId]: [...(prev[conversationId] || []), optimistic],
      }));
      await uploadAndDeliver(conversationId, clientMsgId, media);
    },
    [user, uploadAndDeliver]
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
    async (conversationId: string, media: LocalMediaInput & { size: number }) => {
      if (!user) return;
      if (!isSocketConnected()) {
        throw new Error('Direct send needs a live connection. Stay in the app and try again.');
      }
      const transferId = `p2p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
      const clientMsgId = randomClientId();
      const type = mediaTypeFromMime(media.mediaMimeType);
      const mediaUrl = p2pMediaUrl(transferId);
      const optimistic: LocalMessage = {
        id: clientMsgId,
        conversationId,
        senderId: user.id,
        type,
        content: null,
        mediaUrl,
        mediaName: media.mediaName,
        mediaMimeType: media.mediaMimeType,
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
          mime: media.mediaMimeType,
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
    [user]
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
      rememberP2pFile(info.transferId, info.localUri);
      const mediaUrl = p2pMediaUrl(info.transferId);

      if (info.direction === 'receive') {
        markSavedToPhone({ id: `recv_${info.transferId}`, mediaUrl });
        setMessagesByConv(prev => {
          const list = prev[info.conversationId] || [];
          const patched = list.map(m =>
            m.mediaUrl === mediaUrl
              ? { ...m, localUri: info.localUri, uploading: false, pending: false, uploadProgress: 1 }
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
      const type = mediaTypeFromMime(info.mime);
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
          pending: true,
          localUri: info.localUri,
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
              ? { ...m, localUri: info.localUri, uploading: false, uploadProgress: 1 }
              : m
          ),
        }));
      }
      await deliver(info.conversationId, {
        type,
        content: null,
        mediaUrl,
        mediaName: info.fileName,
        mediaMimeType: info.mime,
        clientMsgId,
      });
    },
    [user, deliver]
  );

  const retry = useCallback(
    async (conversationId: string, clientMsgId: string) => {
      const list = messagesRef.current[conversationId] || [];
      const msg = list.find(m => m.clientMsgId === clientMsgId);
      if (!msg) return;

      if (p2pTransferIdFromUrl(msg.mediaUrl) && msg.localUri) {
        setMessagesByConv(prev => ({
          ...prev,
          [conversationId]: (prev[conversationId] || []).map(m =>
            m.clientMsgId === clientMsgId ? { ...m, pending: true, failed: false } : m
          ),
        }));
        await deliver(conversationId, {
          type: (msg.type || 'file') as MessageType,
          content: null,
          mediaUrl: msg.mediaUrl,
          mediaName: msg.mediaName,
          mediaMimeType: msg.mediaMimeType,
          clientMsgId,
        });
        return;
      }

      if (msg.localUri && (msg.type === 'image' || msg.type === 'file' || msg.type === 'video')) {
        await uploadAndDeliver(conversationId, clientMsgId, {
          type: msg.type,
          localUri: msg.localUri,
          mediaName: msg.mediaName || 'file',
          mediaMimeType: msg.mediaMimeType || 'application/octet-stream',
        });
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
      });
    },
    [deliver, uploadAndDeliver]
  );

  useEffect(() => {
    if (!user) return;
    const retryPending = () => {
      const byConv = messagesRef.current;
      for (const [convId, list] of Object.entries(byConv)) {
        for (const m of list) {
          if (!m.clientMsgId || m.uploading) continue;
          if (!m.pending && !m.failed) continue;
          if (p2pTransferIdFromUrl(m.mediaUrl) && !m.localUri) continue;
          void retry(convId, m.clientMsgId).catch(() => {});
        }
      }
    };
    return onSocketConnect(retryPending);
  }, [user, retry]);

  const messagesFor = useCallback(
    (conversationId: string) => messagesByConv[conversationId] || [],
    [messagesByConv]
  );

  const editMessage = useCallback(async (conversationId: string, messageId: string, content: string) => {
    const updated = normalizeMessage(await api.editMessage(messageId, content));
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: (prev[conversationId] || []).map(m =>
        m.id === messageId ? { ...m, ...updated } : m
      ),
    }));
  }, []);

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
    await api.hideMessages(messageIds);
    setMessagesByConv(prev => ({
      ...prev,
      [conversationId]: (prev[conversationId] || []).filter(m => !messageIds.includes(m.id)),
    }));
  }, []);

  const clearConversation = useCallback(async (conversationId: string) => {
    await api.clearConversation(conversationId);
    setMessagesByConv(prev => ({ ...prev, [conversationId]: [] }));
    refreshConversations().catch(() => {});
  }, [refreshConversations]);

  const value = useMemo(
    () => ({
      conversations,
      refreshConversations,
      messagesFor,
      loadMessages,
      loadOlderMessages,
      send,
      sendLocalMedia,
      sendDirectMedia,
      recordP2pFile,
      beginP2pReceive,
      applyTransferProgress,
      setActiveConversation,
      retry,
      acknowledgeMessages,
      editMessage,
      deleteMessage,
      hideMessages,
      clearConversation,
    }),
    [
      conversations,
      refreshConversations,
      messagesFor,
      loadMessages,
      loadOlderMessages,
      send,
      sendLocalMedia,
      sendDirectMedia,
      recordP2pFile,
      beginP2pReceive,
      applyTransferProgress,
      setActiveConversation,
      retry,
      acknowledgeMessages,
      editMessage,
      deleteMessage,
      hideMessages,
      clearConversation,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat(): ChatContextValue {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error('useChat must be used inside ChatProvider');
  return ctx;
}
