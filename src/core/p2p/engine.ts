import {
  RTCPeerConnection,
  RTCIceCandidate,
  RTCSessionDescription,
} from 'react-native-webrtc';
import {
  CachesDirectoryPath,
  exists,
  unlink,
  writeFile,
  appendFile,
} from '@dr.pogodin/react-native-fs';
import { emitP2pSignal } from '../socket';
import { saveLocalFileToPhone } from '../media/saveToDevice';
import type { P2pIncoming, P2pProgress, P2pSignal } from './types';

const CHUNK = 16 * 1024;
const P2P_MAX_BYTES = 100 * 1024 * 1024;

type FileChannel = {
  binaryType: string;
  readyState: string;
  bufferedAmount: number;
  send: (data: string | ArrayBuffer | ArrayBufferView) => void;
  close: () => void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
};

type PeerExtras = {
  onicecandidate: ((ev: { candidate: unknown }) => void) | null;
  ondatachannel: ((ev: { channel: FileChannel }) => void) | null;
};

type IceServer = { urls: string | string[]; username?: string; credential?: string };

let iceServers: IceServer[] = [{ urls: 'stun:stun.l.google.com:19302' }];

export function setP2pIceServers(servers: IceServer[]) {
  if (Array.isArray(servers) && servers.length) iceServers = servers;
}

type Handlers = {
  onIncoming: (req: P2pIncoming) => void;
  onProgress: (p: P2pProgress) => void;
  onComplete: (info: {
    conversationId: string;
    transferId: string;
    fileName: string;
    mime: string;
    size: number;
    localUri: string;
    direction: 'send' | 'receive';
  }) => void;
  onError: (message: string) => void;
  onIncomingCleared: () => void;
};

let handlers: Handlers | null = null;

type Session = {
  transferId: string;
  conversationId: string;
  role: 'sender' | 'receiver';
  pc: RTCPeerConnection;
  dc: FileChannel | null;
  fileName: string;
  mime: string;
  size: number;
  localUri: string;
  received: number;
  outPath: string | null;
  pendingRemoteIce: unknown[];
};

let session: Session | null = null;
let incoming: P2pIncoming | null = null;
let acceptWaiter: ((ok: boolean) => void) | null = null;
const localByTransfer = new Map<string, string>();
const pendingIceByTransfer = new Map<string, unknown[]>();

export function rememberP2pFile(transferId: string, localUri: string) {
  if (transferId && localUri) localByTransfer.set(transferId, localUri);
}

export function getP2pLocalUri(transferId: string | null | undefined): string | null {
  if (!transferId) return null;
  return localByTransfer.get(transferId) || null;
}

export function setP2pHandlers(h: Handlers | null) {
  handlers = h;
}

function iceConfig() {
  return { iceServers };
}

function closeSession() {
  try {
    session?.dc?.close();
  } catch {
    // ignore
  }
  try {
    session?.pc.close();
  } catch {
    // ignore
  }
  session = null;
  acceptWaiter = null;
}

function safeName(name: string) {
  return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

async function toArrayBuffer(uri: string): Promise<ArrayBuffer> {
  const res = await fetch(uri);
  return res.arrayBuffer();
}

function bufToBase64(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  // RN provides Buffer; DOM btoa is not in the TS lib.
  const BufferImpl = (globalThis as unknown as { Buffer?: { from: (b: Uint8Array) => { toString: (enc: string) => string } } }).Buffer;
  if (BufferImpl) return BufferImpl.from(bytes).toString('base64');
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return (globalThis as unknown as { btoa: (s: string) => string }).btoa(binary);
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(() => resolve(), ms);
  });
}

async function waitDrain(dc: FileChannel) {
  const start = Date.now();
  while (dc.bufferedAmount > 0 && Date.now() - start < 30000) {
    await delay(40);
  }
}

function asPeer(pc: RTCPeerConnection): PeerExtras {
  return pc as unknown as PeerExtras;
}

function wirePeer(pc: RTCPeerConnection, conversationId: string, transferId: string) {
  asPeer(pc).onicecandidate = (ev: { candidate: unknown }) => {
    if (ev?.candidate) {
      emitP2pSignal({
        conversationId,
        transferId,
        type: 'ice',
        payload: ev.candidate,
      });
    }
  };
}

function attachDataChannel(dc: FileChannel, role: 'sender' | 'receiver') {
  if (!session) return;
  session.dc = dc;
  dc.binaryType = 'arraybuffer';

  dc.onopen = () => {
    if (role === 'sender') void sendFileOverChannel();
  };

  dc.onmessage = (ev: { data: unknown }) => {
    void onChannelMessage(ev.data);
  };

  dc.onerror = () => {
    handlers?.onError('Direct transfer failed');
    closeSession();
  };
}

async function sendFileOverChannel() {
  const s = session;
  if (!s?.dc || !s.localUri) return;
  try {
    const buf = await toArrayBuffer(s.localUri);
    if (buf.byteLength > P2P_MAX_BYTES) {
      throw new Error('File is over 100MB');
    }
    s.size = buf.byteLength;
    s.dc.send(
      JSON.stringify({ t: 'meta', name: s.fileName, mime: s.mime, size: s.size })
    );
    let offset = 0;
    while (offset < buf.byteLength) {
      if (!session || session.dc?.readyState !== 'open') return;
      const end = Math.min(offset + CHUNK, buf.byteLength);
      const slice = buf.slice(offset, end);
      session.dc.send(slice);
      offset = end;
      handlers?.onProgress({
        transferId: s.transferId,
        conversationId: s.conversationId,
        fileName: s.fileName,
        sent: offset,
        total: s.size,
        direction: 'send',
      });
    }
    const dc = session?.dc;
    if (!dc) return;
    dc.send(JSON.stringify({ t: 'eof' }));
    await waitDrain(dc);
    rememberP2pFile(s.transferId, s.localUri);
    handlers?.onComplete({
      conversationId: s.conversationId,
      transferId: s.transferId,
      fileName: s.fileName,
      mime: s.mime,
      size: s.size,
      localUri: s.localUri,
      direction: 'send',
    });
    await delay(800);
    closeSession();
  } catch (err) {
    handlers?.onError(err instanceof Error ? err.message : 'Could not send file');
    emitP2pSignal({
      conversationId: s.conversationId,
      transferId: s.transferId,
      type: 'cancel',
    });
    closeSession();
  }
}

async function onChannelMessage(data: unknown) {
  const s = session;
  if (!s) return;

  if (typeof data === 'string') {
    let msg: { t?: string; name?: string; mime?: string; size?: number };
    try {
      msg = JSON.parse(data);
    } catch {
      return;
    }
    if (msg.t === 'meta') {
      s.fileName = msg.name || s.fileName;
      s.mime = msg.mime || s.mime;
      s.size = msg.size || s.size;
      const dest = `${CachesDirectoryPath}/chapp-p2p-${s.transferId}-${safeName(s.fileName)}`;
      s.outPath = dest;
      if (await exists(dest)) await unlink(dest);
      await writeFile(dest, '', 'utf8');
      return;
    }
    if (msg.t === 'eof' && s.outPath) {
      let localUri = s.outPath.startsWith('file://') ? s.outPath : `file://${s.outPath}`;
      try {
        const saved = await saveLocalFileToPhone({
          path: s.outPath,
          fileName: s.fileName,
          mime: s.mime,
        });
        localUri = saved.uri;
      } catch {
        // Keep the cache copy if public storage is unavailable.
      }
      rememberP2pFile(s.transferId, localUri);
      handlers?.onComplete({
        conversationId: s.conversationId,
        transferId: s.transferId,
        fileName: s.fileName,
        mime: s.mime,
        size: s.size,
        localUri,
        direction: 'receive',
      });
      closeSession();
    }
    return;
  }

  let buf: ArrayBuffer | null = null;
  if (data instanceof ArrayBuffer) buf = data;
  else if (data && typeof data === 'object' && 'arrayBuffer' in data) {
    const maybe = data as { arrayBuffer?: () => Promise<ArrayBuffer> };
    if (typeof maybe.arrayBuffer === 'function') buf = await maybe.arrayBuffer();
  }
  if (!buf || !s.outPath) return;
  await appendFile(s.outPath, bufToBase64(buf), 'base64');
  s.received += buf.byteLength;
  handlers?.onProgress({
    transferId: s.transferId,
    conversationId: s.conversationId,
    fileName: s.fileName,
    sent: s.received,
    total: s.size || s.received,
    direction: 'receive',
  });
}

async function applyIce(candidate: unknown) {
  if (!session) return;
  try {
    // @ts-expect-error RN WebRTC candidate shape
    await session.pc.addIceCandidate(new RTCIceCandidate(candidate));
  } catch {
    session.pendingRemoteIce.push(candidate);
  }
}

function queueIce(transferId: string, candidate: unknown) {
  if (session?.transferId === transferId) {
    void applyIce(candidate);
    return;
  }
  const list = pendingIceByTransfer.get(transferId) || [];
  list.push(candidate);
  pendingIceByTransfer.set(transferId, list);
}

function takeQueuedIce(transferId: string) {
  const queued = pendingIceByTransfer.get(transferId) || [];
  pendingIceByTransfer.delete(transferId);
  if (session) session.pendingRemoteIce.push(...queued);
}

async function flushIce() {
  if (!session) return;
  const pending = session.pendingRemoteIce.splice(0);
  for (const c of pending) await applyIce(c);
}

export async function startP2pSend(opts: {
  conversationId: string;
  localUri: string;
  fileName: string;
  mime: string;
  size: number;
  transferId?: string;
}): Promise<void> {
  if (opts.size > P2P_MAX_BYTES) {
    throw new Error('File is over 100MB');
  }
  if (session) throw new Error('A direct transfer is already in progress');

  const transferId =
    opts.transferId || `p2p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  handlers?.onProgress({
    transferId,
    conversationId: opts.conversationId,
    fileName: opts.fileName,
    sent: 0,
    total: opts.size || 1,
    direction: 'send',
  });
  emitP2pSignal({
    conversationId: opts.conversationId,
    transferId,
    type: 'request',
    payload: { fileName: opts.fileName, mime: opts.mime, size: opts.size },
  });

  const accepted = await new Promise<boolean>(resolve => {
    acceptWaiter = resolve;
    setTimeout(() => {
      if (acceptWaiter === resolve) {
        acceptWaiter = null;
        resolve(false);
      }
    }, 45000);
  });
  if (!accepted) {
    emitP2pSignal({ conversationId: opts.conversationId, transferId, type: 'cancel' });
    throw new Error('They declined or did not accept in time');
  }

  const pc = new RTCPeerConnection(iceConfig());
  session = {
    transferId,
    conversationId: opts.conversationId,
    role: 'sender',
    pc,
    dc: null,
    fileName: opts.fileName,
    mime: opts.mime,
    size: opts.size,
    localUri: opts.localUri,
    received: 0,
    outPath: null,
    pendingRemoteIce: [],
  };
  wirePeer(pc, opts.conversationId, transferId);
  takeQueuedIce(transferId);
  const dc = pc.createDataChannel('file', { ordered: true }) as unknown as FileChannel;
  attachDataChannel(dc, 'sender');
  const offer = await pc.createOffer({});
  await pc.setLocalDescription(offer);
  emitP2pSignal({
    conversationId: opts.conversationId,
    transferId,
    type: 'offer',
    payload: pc.localDescription,
  });
}

export function getIncoming(): P2pIncoming | null {
  return incoming;
}

export function rejectIncoming() {
  if (!incoming) return;
  emitP2pSignal({
    conversationId: incoming.conversationId,
    transferId: incoming.transferId,
    type: 'reject',
  });
  incoming = null;
  handlers?.onIncomingCleared();
}

export async function acceptIncoming() {
  if (!incoming) return;
  const req = incoming;
  incoming = null;
  handlers?.onIncomingCleared();

  const pc = new RTCPeerConnection(iceConfig());
  session = {
    transferId: req.transferId,
    conversationId: req.conversationId,
    role: 'receiver',
    pc,
    dc: null,
    fileName: req.fileName,
    mime: req.mime,
    size: req.size,
    localUri: '',
    received: 0,
    outPath: null,
    pendingRemoteIce: [],
  };
  wirePeer(pc, req.conversationId, req.transferId);
  takeQueuedIce(req.transferId);
  asPeer(pc).ondatachannel = (ev: { channel: FileChannel }) => {
    attachDataChannel(ev.channel, 'receiver');
  };
  emitP2pSignal({
    conversationId: req.conversationId,
    transferId: req.transferId,
    type: 'accept',
  });
}

export async function handleP2pSignal(msg: P2pSignal) {
  if (msg.type === 'request') {
    if (session || incoming) {
      emitP2pSignal({
        conversationId: msg.conversationId,
        transferId: msg.transferId,
        type: 'reject',
      });
      return;
    }
    const payload = (msg.payload || {}) as { fileName?: string; mime?: string; size?: number };
    incoming = {
      transferId: msg.transferId,
      conversationId: msg.conversationId,
      fromUserId: msg.fromUserId || '',
      fileName: payload.fileName || 'file',
      mime: payload.mime || 'application/octet-stream',
      size: payload.size || 0,
    };
    handlers?.onIncoming(incoming);
    return;
  }

  if (msg.type === 'accept' && acceptWaiter) {
    const w = acceptWaiter;
    acceptWaiter = null;
    w(true);
    return;
  }

  if (msg.type === 'reject' || msg.type === 'cancel') {
    if (acceptWaiter) {
      const w = acceptWaiter;
      acceptWaiter = null;
      w(false);
    }
    if (incoming?.transferId === msg.transferId) {
      incoming = null;
      handlers?.onIncomingCleared();
    }
    if (session?.transferId === msg.transferId) {
      handlers?.onError('Direct transfer cancelled');
      closeSession();
    }
    return;
  }

  if (msg.type === 'ice') {
    queueIce(msg.transferId, msg.payload);
    return;
  }

  if (!session || session.transferId !== msg.transferId) return;

  if (msg.type === 'offer' && session.role === 'receiver') {
    await session.pc.setRemoteDescription(new RTCSessionDescription(msg.payload as never));
    const answer = await session.pc.createAnswer();
    await session.pc.setLocalDescription(answer);
    emitP2pSignal({
      conversationId: session.conversationId,
      transferId: session.transferId,
      type: 'answer',
      payload: session.pc.localDescription,
    });
    await flushIce();
    return;
  }

  if (msg.type === 'answer' && session.role === 'sender') {
    await session.pc.setRemoteDescription(new RTCSessionDescription(msg.payload as never));
    await flushIce();
  }
}
