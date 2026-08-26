import { AppState } from 'react-native';
import { io, Socket } from 'socket.io-client';
import { API_URL } from '../api/config';
import {
  getAccessToken,
  tryRefreshTokens,
  triggerForceLogout,
  setTokensRefreshedHandler,
} from '../api/client';
import type { ChatMessage, MessageStatus, MessagingStatus, PrivacySettings, SendMessagePayload } from '../api/endpoints';

type MessageListener = (message: ChatMessage) => void;
type StatusListener = (data: {
  messageId: string;
  status: MessageStatus;
  conversationId?: string;
}) => void;
type TypingListener = (data: { conversationId: string; userId: string }) => void;
type PresenceListener = (data: { userId: string; lastSeenAt?: string | null }) => void;
type PrivacyListener = (data: Partial<PrivacySettings>) => void;
type MessagingListener = (data: MessagingStatus) => void;
type P2pSignalListener = (data: {
  conversationId: string;
  transferId: string;
  type: string;
  payload?: unknown;
  fromUserId?: string;
}) => void;
export type FriendLiveEvent =
  | { type: 'request'; id: string; fromUsername: string; createdAt?: string }
  | { type: 'accepted'; id: string; username?: string; conversationId?: string }
  | { type: 'request-gone'; id: string; username?: string }
  | { type: 'removed'; username?: string };
type FriendLiveListener = (event: FriendLiveEvent) => void;

let socket: Socket | null = null;
let socketAuthRecoveryInFlight = false;
const messageListeners = new Set<MessageListener>();
const statusListeners = new Set<StatusListener>();
const typingStartListeners = new Set<TypingListener>();
const typingStopListeners = new Set<TypingListener>();
const onlineListeners = new Set<PresenceListener>();
const offlineListeners = new Set<PresenceListener>();
const p2pListeners = new Set<P2pSignalListener>();
const privacyListeners = new Set<PrivacyListener>();
const messagingListeners = new Set<MessagingListener>();
const friendListeners = new Set<FriendLiveListener>();
const connectListeners = new Set<() => void>();

/** Connect with the current accessToken; on auth failure refresh once and reconnect. */
export function connectSocket(): void {
  const token = getAccessToken();
  if (!token) return;
  if (socket?.connected) {
    applySocketToken(token);
    return;
  }
  if (socket) {
    applySocketToken(token);
    socket.connect();
    return;
  }

  socket = io(API_URL, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 15000,
    timeout: 20000,
  });

  socket.on('message:new', (message: ChatMessage) => {
    messageListeners.forEach(fn => fn(message));
  });

  socket.on('message:status', (data: { messageId: string; status: MessageStatus; conversationId?: string }) => {
    statusListeners.forEach(fn => fn(data));
  });

  // Some deployments may emit delivered/seen directly; treat them as status updates.
  socket.on('message:delivered', (data: { messageId: string; conversationId?: string }) => {
    statusListeners.forEach(fn => fn({ ...data, status: 'delivered' }));
  });
  socket.on('message:seen', (data: { messageId: string; conversationId?: string }) => {
    statusListeners.forEach(fn => fn({ ...data, status: 'seen' }));
  });

  socket.on('typing:start', (data: { conversationId: string; userId: string }) => {
    typingStartListeners.forEach(fn => fn(data));
  });
  socket.on('typing:stop', (data: { conversationId: string; userId: string }) => {
    typingStopListeners.forEach(fn => fn(data));
  });

  socket.on('user:online', (data: { userId: string }) => {
    onlineListeners.forEach(fn => fn(data));
  });
  socket.on('user:offline', (data: { userId: string; lastSeenAt?: string | null }) => {
    offlineListeners.forEach(fn => fn(data));
  });

  socket.on('privacy:updated', (data: Partial<PrivacySettings>) => {
    const patch: Partial<PrivacySettings> = {};
    if (typeof data?.hideLastSeen === 'boolean') patch.hideLastSeen = data.hideLastSeen;
    if (typeof data?.hideOnline === 'boolean') patch.hideOnline = data.hideOnline;
    if (typeof data?.hideReadReceipts === 'boolean') patch.hideReadReceipts = data.hideReadReceipts;
    if (
      typeof data?.hidePresence === 'boolean' &&
      typeof data?.hideLastSeen !== 'boolean' &&
      typeof data?.hideOnline !== 'boolean'
    ) {
      patch.hideLastSeen = data.hidePresence;
      patch.hideOnline = data.hidePresence;
    }
    if (Object.keys(patch).length === 0) return;
    privacyListeners.forEach(fn => fn(patch));
  });

  socket.on('messaging:updated', (data: MessagingStatus) => {
    if (!data?.username || typeof data.canMessage !== 'boolean') return;
    messagingListeners.forEach(fn => fn(data));
  });

  socket.on(
    'friend:request',
    (data: { id?: string; fromUsername?: string; createdAt?: string }) => {
      if (!data?.id || !data.fromUsername) return;
      friendListeners.forEach(fn =>
        fn({
          type: 'request',
          id: String(data.id),
          fromUsername: data.fromUsername,
          createdAt: data.createdAt,
        })
      );
    }
  );
  socket.on(
    'friend:accepted',
    (data: { id?: string; username?: string; conversationId?: string }) => {
      if (!data?.id) return;
      friendListeners.forEach(fn =>
        fn({
          type: 'accepted',
          id: String(data.id),
          username: data.username,
          conversationId: data.conversationId,
        })
      );
    }
  );
  socket.on('friend:request-gone', (data: { id?: string; username?: string }) => {
    if (!data?.id) return;
    friendListeners.forEach(fn =>
      fn({ type: 'request-gone', id: String(data.id), username: data.username })
    );
  });
  socket.on('friend:removed', (data: { username?: string }) => {
    friendListeners.forEach(fn => fn({ type: 'removed', username: data?.username }));
  });

  socket.on('session:kicked', (data: { reason?: string }) => {
    void triggerForceLogout(data?.reason || 'Session revoked');
  });

  socket.on('p2p:signal', (data: Parameters<P2pSignalListener>[0]) => {
    p2pListeners.forEach(fn => fn(data));
  });

  socket.on('connect', () => {
    emitAppPresence(AppState.currentState === 'active');
    connectListeners.forEach(fn => fn());
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('../push/fcm').flushPushTokenToSocket();
    } catch {
      // FCM is optional
    }
  });

  socket.on('connect_error', async err => {
    if (!isSocketAuthError(err.message)) return;
    if (socketAuthRecoveryInFlight) return;
    socketAuthRecoveryInFlight = true;
    try {
      const outcome = await tryRefreshTokens();
      if (outcome === 'ok' && socket) {
        applySocketToken(getAccessToken());
        socket.connect();
        return;
      }
      if (outcome === 'rejected') {
        await triggerForceLogout(err.message);
      }
      // Network blips: Socket.io reconnects on its own. Do not sign out.
    } finally {
      socketAuthRecoveryInFlight = false;
    }
  });
}

function isSocketAuthError(message: string): boolean {
  return /jwt|token|session|device|account|unauthorized|auth/i.test(message || '');
}

function applySocketToken(token: string | null) {
  if (!socket || !token) return;
  (socket.auth as { token?: string }).token = token;
}

setTokensRefreshedHandler(access => {
  applySocketToken(access);
  if (socket && access && !socket.connected) socket.connect();
});

export function disconnectSocket(): void {
  if (socket) {
    socket.removeAllListeners();
    socket.disconnect();
    socket = null;
  }
}

export function isSocketConnected(): boolean {
  return !!socket && socket.connected;
}

export function onSocketConnect(fn: () => void): () => void {
  connectListeners.add(fn);
  return () => {
    connectListeners.delete(fn);
  };
}

export function waitUntilSocketConnected(timeoutMs = 10000): Promise<boolean> {
  if (socket?.connected) return Promise.resolve(true);
  if (!getAccessToken()) return Promise.resolve(false);
  connectSocket();
  return new Promise(resolve => {
    if (socket?.connected) {
      resolve(true);
      return;
    }
    let settled = false;
    const finish = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      unsub();
      resolve(ok);
    };
    const unsub = onSocketConnect(() => finish(true));
    const timer = setTimeout(() => finish(!!socket?.connected), timeoutMs);
    if (socket?.connected) finish(true);
  });
}

export function onNewMessage(fn: MessageListener): () => void {
  messageListeners.add(fn);
  return () => {
    messageListeners.delete(fn);
  };
}

export function onMessageStatus(fn: StatusListener): () => void {
  statusListeners.add(fn);
  return () => {
    statusListeners.delete(fn);
  };
}

export function onTyping(
  onStart: TypingListener,
  onStop: TypingListener
): () => void {
  typingStartListeners.add(onStart);
  typingStopListeners.add(onStop);
  return () => {
    typingStartListeners.delete(onStart);
    typingStopListeners.delete(onStop);
  };
}

export function onPresence(
  onOnline: PresenceListener,
  onOffline: PresenceListener
): () => void {
  onlineListeners.add(onOnline);
  offlineListeners.add(onOffline);
  return () => {
    onlineListeners.delete(onOnline);
    offlineListeners.delete(onOffline);
  };
}

export function onPrivacyUpdated(fn: PrivacyListener): () => void {
  privacyListeners.add(fn);
  return () => {
    privacyListeners.delete(fn);
  };
}

export function onMessagingUpdated(fn: MessagingListener): () => void {
  messagingListeners.add(fn);
  return () => {
    messagingListeners.delete(fn);
  };
}

export function onFriendLive(fn: FriendLiveListener): () => void {
  friendListeners.add(fn);
  return () => {
    friendListeners.delete(fn);
  };
}

export function onP2pSignal(fn: P2pSignalListener): () => void {
  p2pListeners.add(fn);
  return () => {
    p2pListeners.delete(fn);
  };
}

export function emitAppPresence(active: boolean): void {
  if (!socket || !socket.connected) return;
  socket.emit(active ? 'presence:active' : 'presence:away');
}

export function emitFcmToken(token: string): void {
  if (!socket || !socket.connected || !token) return;
  socket.emit('fcm:token', { token });
}

export function emitP2pSignal(data: {
  conversationId: string;
  transferId: string;
  type: string;
  payload?: unknown;
}): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const ghost = require('../ghost/socket') as { tryEmitGhostP2p?: (d: typeof data) => boolean };
    if (ghost.tryEmitGhostP2p?.(data)) return true;
  } catch {
    // ghost socket is optional
  }
  if (!socket || !socket.connected) return false;
  socket.emit('p2p:signal', data);
  return true;
}

export function sendTyping(conversationId: string, typing: boolean): void {
  if (!socket || !socket.connected) return;
  socket.emit(typing ? 'typing:start' : 'typing:stop', { conversationId });
}

export function markDelivered(messageId: string): void {
  if (!socket || !socket.connected) return;
  socket.emit('message:delivered', { messageId });
}

export function markSeen(opts: {
  messageId?: string;
  conversationId?: string;
  messageIds?: string[];
}): void {
  if (!socket || !socket.connected) return;
  socket.emit('message:seen', opts);
}

export function sendMessage(data: SendMessagePayload): Promise<ChatMessage> {
  return new Promise((resolve, reject) => {
    if (!socket || !socket.connected) {
      reject(new Error('Not connected. Check your network and try again.'));
      return;
    }
    socket
      .timeout(8000)
      .emit(
        'message:send',
        data,
        (err: Error | null, resp: { message?: ChatMessage; error?: string }) => {
          if (err) return reject(new Error('Send timed out'));
          if (resp.error || !resp.message) return reject(new Error(resp.error || 'Send failed'));
          resolve(resp.message);
        }
      );
  });
}
