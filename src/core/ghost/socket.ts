import { io, Socket } from 'socket.io-client';
import { API_URL } from '../api/config';
import type { GhostMessage } from './api';
import { handleP2pSignal } from '../p2p/engine';
import type { P2pSignal } from '../p2p/types';

type RoomSock = { socket: Socket; token: string };

const sockets = new Map<string, RoomSock>();
let activeRoomId: string | null = null;

const messageListeners = new Set<(m: GhostMessage) => void>();
const statusListeners = new Set<(d: { roomId: string; messageId: string; status: string }) => void>();
const joinedListeners = new Set<
  (d: {
    roomId: string;
    memberId: string;
    ordinal: number;
    publicKey: string;
    joinEvent?: GhostMessage;
  }) => void
>();
const endedListeners = new Set<(d: { roomId: string }) => void>();
const extendedListeners = new Set<(d: { roomId: string; expiresAt: string }) => void>();
const peerChatListeners = new Set<(d: { roomId: string; inChat: boolean }) => void>();
const typingListeners = new Set<(d: { roomId: string; typing: boolean }) => void>();
const editedListeners = new Set<(m: GhostMessage) => void>();
const deletedListeners = new Set<(d: { roomId: string; ids: string[] }) => void>();
const connectListeners = new Set<(roomId: string) => void>();

function sock(roomId?: string | null): Socket | null {
  const id = roomId || activeRoomId;
  if (!id) return null;
  return sockets.get(id)?.socket || null;
}

export function ghostRoomId(): string | null {
  return activeRoomId;
}

export function tryEmitGhostP2p(data: P2pSignal): boolean {
  const s = sock();
  if (!s?.connected || !activeRoomId) return false;
  if (String(data.conversationId) !== String(activeRoomId)) return false;
  s.emit('p2p:signal', data);
  return true;
}

function bind(roomId: string, socket: Socket): void {
  socket.on('connect', () => {
    connectListeners.forEach(fn => fn(roomId));
  });
  socket.on('ghost:message', (m: GhostMessage) => {
    messageListeners.forEach(fn => fn({ ...m, roomId: m.roomId || roomId }));
  });
  socket.on('ghost:status', (d: { messageId: string; status: string }) => {
    statusListeners.forEach(fn => fn({ ...d, roomId }));
  });
  socket.on(
    'ghost:joined',
    (d: { memberId: string; ordinal: number; publicKey: string; joinEvent?: GhostMessage }) => {
      joinedListeners.forEach(fn => fn({ ...d, roomId }));
    }
  );
  socket.on('ghost:ended', (d: { roomId?: string }) => {
    endedListeners.forEach(fn => fn({ roomId: d.roomId || roomId }));
  });
  socket.on('ghost:extended', (d: { expiresAt: string; roomId?: string }) => {
    extendedListeners.forEach(fn => fn({ roomId: d.roomId || roomId, expiresAt: d.expiresAt }));
  });
  socket.on('ghost:peer-chat', (d: { inChat: boolean }) => {
    peerChatListeners.forEach(fn => fn({ roomId, inChat: !!d.inChat }));
  });
  socket.on('ghost:typing', (d: { typing: boolean }) => {
    typingListeners.forEach(fn => fn({ roomId, typing: !!d.typing }));
  });
  socket.on('ghost:edited', (m: GhostMessage) => {
    editedListeners.forEach(fn => fn({ ...m, roomId: m.roomId || roomId }));
  });
  socket.on('ghost:deleted', (d: { ids: string[]; roomId?: string }) => {
    deletedListeners.forEach(fn => fn({ roomId: d.roomId || roomId, ids: d.ids || [] }));
  });
  socket.on('p2p:signal', (d: P2pSignal) => {
    if (activeRoomId && String(d.conversationId) === String(activeRoomId)) handleP2pSignal(d);
  });
}

function ensureGhostSocket(token: string, roomId: string): void {
  const existing = sockets.get(roomId);
  if (existing) {
    if (!existing.socket.connected) existing.socket.connect();
    return;
  }
  const socket = io(`${API_URL}/ghost`, {
    auth: { token },
    transports: ['websocket', 'polling'],
    reconnection: true,
  });
  bind(roomId, socket);
  sockets.set(roomId, { socket, token });
}

export function connectGhostSocket(token: string, roomId: string): void {
  ensureGhostSocket(token, roomId);
  activeRoomId = roomId;
}

export function syncGhostSockets(rooms: { roomId: string; token: string }[]): void {
  const keep = new Set(rooms.map(r => r.roomId));
  for (const [id, entry] of sockets) {
    if (!keep.has(id)) {
      entry.socket.removeAllListeners();
      entry.socket.disconnect();
      sockets.delete(id);
      if (activeRoomId === id) activeRoomId = null;
    }
  }
  for (const room of rooms) ensureGhostSocket(room.token, room.roomId);
}

export function setActiveGhostRoom(roomId: string | null): void {
  if (activeRoomId && activeRoomId !== roomId) {
    const prev = sock(activeRoomId);
    if (prev?.connected) prev.emit('ghost:out-chat');
  }
  activeRoomId = roomId;
}

export function disconnectGhostSocket(): void {
  if (activeRoomId) {
    const s = sock(activeRoomId);
    if (s?.connected) s.emit('ghost:out-chat');
  }
  activeRoomId = null;
}

export function disconnectAllGhost(): void {
  for (const entry of sockets.values()) {
    entry.socket.removeAllListeners();
    entry.socket.disconnect();
  }
  sockets.clear();
  activeRoomId = null;
}

export function ghostInChat(on: boolean): void {
  const s = sock();
  if (!s?.connected) return;
  s.emit(on ? 'ghost:in-chat' : 'ghost:out-chat');
}

export function ghostTyping(typing: boolean): void {
  const s = sock();
  if (!s?.connected) return;
  s.emit('ghost:typing', { typing });
}

export function ghostDelivered(messageId: string): void {
  const s = sock();
  if (!s?.connected) return;
  s.emit('ghost:delivered', { messageId });
}

export function ghostSeen(messageIds: string[]): void {
  const s = sock();
  if (!s?.connected) return;
  s.emit('ghost:seen', { messageIds });
}

export function ghostSend(e2e: unknown): Promise<GhostMessage> {
  return new Promise((resolve, reject) => {
    const s = sock();
    if (!s?.connected) {
      reject(new Error('Ghost chat is not connected'));
      return;
    }
    s.timeout(8000).emit(
      'ghost:send',
      { e2e },
      (err: Error | null, resp: { message?: GhostMessage; error?: string }) => {
        if (err) return reject(new Error('Send timed out'));
        if (resp.error || !resp.message) return reject(new Error(resp.error || 'Send failed'));
        resolve(resp.message);
      }
    );
  });
}

export function ghostEdit(messageId: string, e2e: unknown): Promise<GhostMessage> {
  return new Promise((resolve, reject) => {
    const s = sock();
    if (!s?.connected) {
      reject(new Error('Ghost chat is not connected'));
      return;
    }
    s.timeout(8000).emit(
      'ghost:edit',
      { messageId, e2e },
      (err: Error | null, resp: { message?: GhostMessage; error?: string }) => {
        if (err) return reject(new Error('Edit timed out'));
        if (resp.error || !resp.message) return reject(new Error(resp.error || 'Edit failed'));
        resolve(resp.message);
      }
    );
  });
}

export function ghostDelete(messageIds: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    const s = sock();
    if (!s?.connected) {
      reject(new Error('Ghost chat is not connected'));
      return;
    }
    s.timeout(8000).emit(
      'ghost:delete',
      { messageIds },
      (err: Error | null, resp: { ids?: string[]; error?: string }) => {
        if (err) return reject(new Error('Delete timed out'));
        if (resp.error) return reject(new Error(resp.error));
        resolve(resp.ids || []);
      }
    );
  });
}

export function onGhostMessage(fn: (m: GhostMessage) => void): () => void {
  messageListeners.add(fn);
  return () => messageListeners.delete(fn);
}
export function onGhostStatus(
  fn: (d: { roomId: string; messageId: string; status: string }) => void
): () => void {
  statusListeners.add(fn);
  return () => statusListeners.delete(fn);
}
export function onGhostJoined(
  fn: (d: {
    roomId: string;
    memberId: string;
    ordinal: number;
    publicKey: string;
    joinEvent?: GhostMessage;
  }) => void
): () => void {
  joinedListeners.add(fn);
  return () => joinedListeners.delete(fn);
}
export function onGhostEnded(fn: (d: { roomId: string }) => void): () => void {
  endedListeners.add(fn);
  return () => endedListeners.delete(fn);
}
export function onGhostExtended(fn: (d: { roomId: string; expiresAt: string }) => void): () => void {
  extendedListeners.add(fn);
  return () => extendedListeners.delete(fn);
}
export function onGhostPeerChat(fn: (d: { roomId: string; inChat: boolean }) => void): () => void {
  peerChatListeners.add(fn);
  return () => peerChatListeners.delete(fn);
}
export function onGhostTyping(fn: (d: { roomId: string; typing: boolean }) => void): () => void {
  typingListeners.add(fn);
  return () => typingListeners.delete(fn);
}
export function onGhostEdited(fn: (m: GhostMessage) => void): () => void {
  editedListeners.add(fn);
  return () => editedListeners.delete(fn);
}
export function onGhostDeleted(fn: (d: { roomId: string; ids: string[] }) => void): () => void {
  deletedListeners.add(fn);
  return () => deletedListeners.delete(fn);
}
export function onGhostConnect(fn: (roomId: string) => void): () => void {
  connectListeners.add(fn);
  return () => connectListeners.delete(fn);
}
