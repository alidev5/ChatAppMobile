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
  readFile,
  stat,
} from '@dr.pogodin/react-native-fs';
import { emitP2pSignal } from '../socket';
import {
  guessMime,
  materializeLocalFile,
  namedForSave,
  saveLocalFileToPhone,
  sniffMime,
} from '../media/saveToDevice';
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
  onDecline?: () => void;
  onCancelled?: () => void;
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
  writeLock: Promise<void>;
};

let session: Session | null = null;
let incoming: P2pIncoming | null = null;
let acceptWaiter: ((ok: boolean) => void) | null = null;
let waitingSendId: string | null = null;
let waitingConversationId: string | null = null;
let channelWatch: ReturnType<typeof setTimeout> | null = null;
let failMessage = '';
const localByTransfer = new Map<string, string>();
const pendingIceByTransfer = new Map<string, unknown[]>();
const pendingOfferByTransfer = new Map<string, unknown>();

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

function clearChannelWatch() {
  if (!channelWatch) return;
  clearTimeout(channelWatch);
  channelWatch = null;
}

function watchChannelOpen() {
  clearChannelWatch();
  channelWatch = setTimeout(() => {
    if (session?.dc?.readyState === 'open') return;
    const s = session;
    if (s) {
      emitP2pSignal({ conversationId: s.conversationId, transferId: s.transferId, type: 'cancel' });
    }
    handlers?.onError('Direct transfer timed out. Try again while both stay in the app.');
    closeSession();
  }, 25000);
}

function closeSession() {
  clearChannelWatch();
  waitingSendId = null;
  waitingConversationId = null;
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

export function cancelP2pTransfer(transferId?: string) {
  const activeId = session?.transferId || incoming?.transferId || waitingSendId;
  if (transferId && activeId && transferId !== activeId) return;
  if (!session && !incoming && !acceptWaiter && !waitingSendId) return;
  failMessage = 'Cancelled';
  const s = session;
  const inc = incoming;
  const conversationId = s?.conversationId || inc?.conversationId || waitingConversationId;
  const id = s?.transferId || inc?.transferId || waitingSendId;
  waitingSendId = null;
  waitingConversationId = null;
  if (conversationId && id) {
    emitP2pSignal({ conversationId, transferId: id, type: 'cancel' });
  }
  if (acceptWaiter) {
    const w = acceptWaiter;
    acceptWaiter = null;
    w(false);
  }
  incoming = null;
  handlers?.onIncomingCleared();
  handlers?.onCancelled?.();
  closeSession();
}

function safeName(name: string) {
  return String(name || 'file').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 120);
}

async function toArrayBuffer(uri: string, fileName: string): Promise<ArrayBuffer> {
  const path = await materializeLocalFile(uri, fileName);
  const b64 = await readFile(path, 'base64');
  const BufferImpl = (globalThis as unknown as {
    Buffer?: { from: (s: string, enc: string) => Uint8Array };
  }).Buffer;
  if (BufferImpl) {
    const nodeBuf = BufferImpl.from(b64, 'base64');
    const bytes = nodeBuf instanceof Uint8Array ? nodeBuf : new Uint8Array(nodeBuf as unknown as ArrayBuffer);
    const copy = new Uint8Array(bytes.byteLength);
    copy.set(bytes);
    return copy.buffer;
  }
  const binary = (globalThis as unknown as { atob: (s: string) => string }).atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out.buffer;
}

function bytesFromMessage(data: unknown): Uint8Array | null {
  if (!data) return null;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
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

function plainSdp(desc: unknown): { type: string; sdp: string } | null {
  if (!desc || typeof desc !== 'object') return null;
  const d = desc as { type?: string; sdp?: string };
  if (!d.type || typeof d.sdp !== 'string') return null;
  return { type: d.type, sdp: d.sdp };
}

function plainIce(candidate: unknown): {
  candidate: string;
  sdpMid: string | null;
  sdpMLineIndex: number | null;
} | null {
  if (!candidate || typeof candidate !== 'object') return null;
  const c = candidate as {
    candidate?: string;
    sdpMid?: string | null;
    sdpMLineIndex?: number | null;
    toJSON?: () => { candidate?: string; sdpMid?: string | null; sdpMLineIndex?: number | null };
  };
  const raw = typeof c.toJSON === 'function' ? c.toJSON() : c;
  if (typeof raw?.candidate !== 'string' || !raw.candidate) return null;
  return {
    candidate: raw.candidate,
    sdpMid: raw.sdpMid ?? null,
    sdpMLineIndex: typeof raw.sdpMLineIndex === 'number' ? raw.sdpMLineIndex : null,
  };
}

function mustEmit(data: Parameters<typeof emitP2pSignal>[0]) {
  if (!emitP2pSignal(data)) {
    throw new Error('Could not reach them. Stay in the app and try again.');
  }
}

function wirePeer(pc: RTCPeerConnection, conversationId: string, transferId: string) {
  const sendIce = (candidate: unknown) => {
    const payload = plainIce(candidate);
    if (!payload) return;
    emitP2pSignal({ conversationId, transferId, type: 'ice', payload });
  };
  asPeer(pc).onicecandidate = (ev: { candidate: unknown }) => {
    if (ev?.candidate) sendIce(ev.candidate);
  };
  const pcAny = pc as unknown as {
    addEventListener?: (type: string, fn: (ev: { candidate?: unknown; channel?: FileChannel }) => void) => void;
  };
  pcAny.addEventListener?.('icecandidate', ev => {
    if (ev?.candidate) sendIce(ev.candidate);
  });
}

function attachDataChannel(dc: FileChannel, role: 'sender' | 'receiver') {
  if (!session) return;
  session.dc = dc;
  dc.binaryType = 'arraybuffer';
  let opened = false;

  const onOpen = () => {
    if (opened) return;
    opened = true;
    clearChannelWatch();
    if (role === 'sender') void sendFileOverChannel();
  };

  dc.onopen = onOpen;
  dc.onmessage = (ev: { data: unknown }) => {
    void onChannelMessage(ev.data);
  };
  dc.onerror = () => {
    handlers?.onError('Direct transfer failed');
    closeSession();
  };

  const anyDc = dc as unknown as {
    addEventListener?: (type: string, fn: (ev?: { data?: unknown }) => void) => void;
  };
  anyDc.addEventListener?.('open', onOpen);
  if (dc.readyState === 'open') onOpen();
}

async function sendFileOverChannel() {
  const s = session;
  if (!s?.dc || !s.localUri) return;
  try {
    const buf = await toArrayBuffer(s.localUri, s.fileName);
    if (buf.byteLength > P2P_MAX_BYTES) {
      throw new Error('File is over 100MB');
    }
    const bytes = new Uint8Array(buf);
    s.size = bytes.byteLength;
    const sniffed = sniffMime(bytes.subarray(0, 16));
    if (sniffed) s.mime = sniffed;
    s.fileName = namedForSave(s.fileName, s.mime);
    s.dc.send(
      JSON.stringify({ t: 'meta', name: s.fileName, mime: s.mime, size: s.size })
    );
    let offset = 0;
    while (offset < bytes.byteLength) {
      if (!session || session.dc?.readyState !== 'open') return;
      while (session.dc.bufferedAmount > 512 * 1024) {
        await delay(20);
        if (!session || session.dc?.readyState !== 'open') return;
      }
      const end = Math.min(offset + CHUNK, bytes.byteLength);
      session.dc.send(bytes.subarray(offset, end));
      offset = end;
      failMessage = '';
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
  const owner = session;
  if (!owner) return;
  const run = () => processChannelMessage(data, owner.transferId);
  owner.writeLock = owner.writeLock.then(run, run);
  await owner.writeLock;
}

async function processChannelMessage(data: unknown, transferId: string) {
  const s = session;
  if (!s || s.transferId !== transferId) return;

  if (typeof data === 'string') {
    let msg: { t?: string; name?: string; mime?: string; size?: number };
    try {
      msg = JSON.parse(data.replace(/\0+$/g, ''));
    } catch {
      return;
    }
    if (msg.t === 'meta') {
      s.fileName = namedForSave(msg.name || s.fileName, msg.mime || s.mime);
      s.mime = guessMime(s.fileName, msg.mime || s.mime);
      s.size = msg.size || s.size;
      const dest = `${CachesDirectoryPath}/chapp-p2p-${s.transferId}-${safeName(s.fileName)}`;
      s.outPath = dest;
      s.received = 0;
      if (await exists(dest)) await unlink(dest);
      return;
    }
    if (msg.t === 'eof' && s.outPath) {
      try {
        const info = await stat(s.outPath);
        if (s.size && Number(info.size) !== s.size) {
          throw new Error('Direct file arrived incomplete. Try again.');
        }
      } catch (err) {
        handlers?.onError(err instanceof Error ? err.message : 'Direct file is unreadable');
        closeSession();
        return;
      }
      let localUri = s.outPath.startsWith('file://') ? s.outPath : `file://${s.outPath}`;
      try {
        await saveLocalFileToPhone({
          path: s.outPath,
          fileName: s.fileName,
          mime: s.mime,
        });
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

  const bytes = bytesFromMessage(data);
  if (!bytes || !s.outPath) return;
  if (s.received === 0) {
    const sniffed = sniffMime(bytes);
    if (sniffed) {
      s.mime = sniffed;
      s.fileName = namedForSave(s.fileName, s.mime);
    }
  }
  const copy = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const b64 = bufToBase64(copy);
  if (s.received === 0) {
    await writeFile(s.outPath, b64, 'base64');
  } else {
    await appendFile(s.outPath, b64, 'base64');
  }
  s.received += bytes.byteLength;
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
  const payload = plainIce(candidate);
  if (!payload) return;
  if (!session.pc.remoteDescription) {
    session.pendingRemoteIce.push(payload);
    return;
  }
  try {
    await session.pc.addIceCandidate(new RTCIceCandidate(payload as never));
  } catch {
    session.pendingRemoteIce.push(payload);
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
  failMessage = '';

  const transferId =
    opts.transferId || `p2p_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  mustEmit({
    conversationId: opts.conversationId,
    transferId,
    type: 'request',
    payload: {
      fileName: namedForSave(opts.fileName, opts.mime),
      mime: guessMime(opts.fileName, opts.mime),
      size: opts.size,
    },
  });
  waitingSendId = transferId;
  waitingConversationId = opts.conversationId;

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
    const declined = failMessage === 'They declined';
    const cancelledByMe = failMessage === 'Cancelled';
    const msg = failMessage || 'They did not accept in time';
    failMessage = '';
    waitingSendId = null;
    waitingConversationId = null;
    if (cancelledByMe) throw new Error('Cancelled');
    emitP2pSignal({ conversationId: opts.conversationId, transferId, type: 'cancel' });
    if (declined) handlers?.onDecline?.();
    else handlers?.onError(msg);
    throw new Error(msg);
  }
  waitingSendId = null;
  waitingConversationId = null;

  handlers?.onProgress({
    transferId,
    conversationId: opts.conversationId,
    fileName: namedForSave(opts.fileName, opts.mime),
    sent: 0,
    total: opts.size || 1,
    direction: 'send',
  });

  const pc = new RTCPeerConnection(iceConfig());
  session = {
    transferId,
    conversationId: opts.conversationId,
    role: 'sender',
    pc,
    dc: null,
    fileName: namedForSave(opts.fileName, opts.mime),
    mime: guessMime(opts.fileName, opts.mime),
    size: opts.size,
    localUri: opts.localUri,
    received: 0,
    outPath: null,
    pendingRemoteIce: [],
    writeLock: Promise.resolve(),
  };
  wirePeer(pc, opts.conversationId, transferId);
  takeQueuedIce(transferId);
  const dc = pc.createDataChannel('file', { ordered: true }) as unknown as FileChannel;
  attachDataChannel(dc, 'sender');
  const offer = await pc.createOffer({});
  await pc.setLocalDescription(offer);
  const sdp = plainSdp(pc.localDescription) || plainSdp(offer);
  if (!sdp) throw new Error('Could not start the direct transfer');
  mustEmit({
    conversationId: opts.conversationId,
    transferId,
    type: 'offer',
    payload: sdp,
  });
  watchChannelOpen();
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
    writeLock: Promise.resolve(),
  };
  wirePeer(pc, req.conversationId, req.transferId);
  takeQueuedIce(req.transferId);
  asPeer(pc).ondatachannel = (ev: { channel: FileChannel }) => {
    attachDataChannel(ev.channel, 'receiver');
  };
  const pcAny = pc as unknown as {
    addEventListener?: (type: string, fn: (ev: { channel?: FileChannel }) => void) => void;
  };
  pcAny.addEventListener?.('datachannel', ev => {
    if (ev?.channel) attachDataChannel(ev.channel, 'receiver');
  });
  mustEmit({
    conversationId: req.conversationId,
    transferId: req.transferId,
    type: 'accept',
  });
  watchChannelOpen();

  const earlyOffer = pendingOfferByTransfer.get(req.transferId);
  if (earlyOffer) {
    pendingOfferByTransfer.delete(req.transferId);
    await handleP2pSignal({
      conversationId: req.conversationId,
      transferId: req.transferId,
      type: 'offer',
      payload: earlyOffer,
    });
  }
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
      fileName: namedForSave(payload.fileName || 'file', payload.mime),
      mime: guessMime(payload.fileName, payload.mime || 'application/octet-stream'),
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

  if (msg.type === 'peer-offline') {
    failMessage = 'They are not in the app right now';
    if (acceptWaiter) {
      const w = acceptWaiter;
      acceptWaiter = null;
      w(false);
      incoming = null;
      handlers?.onIncomingCleared();
      closeSession();
      return;
    }
    if (incoming?.transferId === msg.transferId) {
      incoming = null;
      handlers?.onIncomingCleared();
    }
    if (!session || session.transferId === msg.transferId) {
      handlers?.onError('They are not in the app right now');
      closeSession();
    }
    return;
  }

  if (msg.type === 'reject' || msg.type === 'cancel') {
    const forWaiter = !!waitingSendId && waitingSendId === msg.transferId;
    const forIncoming = incoming?.transferId === msg.transferId;
    const forSession = session?.transferId === msg.transferId;
    if (!forWaiter && !forIncoming && !forSession) return;
    if (msg.type === 'reject') failMessage = 'They declined';
    if (msg.type === 'cancel') failMessage = 'They cancelled';
    if (forWaiter && acceptWaiter) {
      const w = acceptWaiter;
      acceptWaiter = null;
      w(false);
    }
    if (forWaiter) {
      waitingSendId = null;
      waitingConversationId = null;
    }
    if (forIncoming) {
      incoming = null;
      handlers?.onIncomingCleared();
    }
    if (forSession) {
      handlers?.onError(msg.type === 'reject' ? 'They declined' : 'They cancelled');
      closeSession();
    }
    return;
  }

  if (msg.type === 'ice') {
    queueIce(msg.transferId, msg.payload);
    return;
  }

  if (!session || session.transferId !== msg.transferId) {
    if (msg.type === 'offer') {
      pendingOfferByTransfer.set(msg.transferId, msg.payload);
    }
    return;
  }

  try {
    if (msg.type === 'offer' && session.role === 'receiver') {
      const offer = plainSdp(msg.payload);
      if (!offer) return;
      await session.pc.setRemoteDescription(new RTCSessionDescription(offer as never));
      const answer = await session.pc.createAnswer();
      await session.pc.setLocalDescription(answer);
      const sdp = plainSdp(session.pc.localDescription) || plainSdp(answer);
      if (!sdp) return;
      emitP2pSignal({
        conversationId: session.conversationId,
        transferId: session.transferId,
        type: 'answer',
        payload: sdp,
      });
      await flushIce();
      return;
    }

    if (msg.type === 'answer' && session.role === 'sender') {
      const answer = plainSdp(msg.payload);
      if (!answer) return;
      await session.pc.setRemoteDescription(new RTCSessionDescription(answer as never));
      await flushIce();
    }
  } catch (err) {
    handlers?.onError(err instanceof Error ? err.message : 'Direct connection failed');
    closeSession();
  }
}
