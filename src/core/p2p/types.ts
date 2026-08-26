export type P2pSignalType =
  | 'request'
  | 'accept'
  | 'reject'
  | 'offer'
  | 'answer'
  | 'ice'
  | 'cancel'
  | 'peer-offline'
  | 'blocked';

export type P2pSignal = {
  conversationId: string;
  transferId: string;
  type: P2pSignalType;
  payload?: unknown;
  fromUserId?: string;
};

export type P2pIncoming = {
  transferId: string;
  conversationId: string;
  fromUserId: string;
  fileName: string;
  mime: string;
  size: number;
};

export type P2pProgress = {
  transferId: string;
  conversationId: string;
  fileName: string;
  sent: number;
  total: number;
  direction: 'send' | 'receive';
};

export function p2pMediaUrl(transferId: string): string {
  return `p2p:${transferId}`;
}

export function p2pTransferIdFromUrl(mediaUrl: string | null | undefined): string | null {
  if (!mediaUrl || !mediaUrl.startsWith('p2p:')) return null;
  return mediaUrl.slice(4) || null;
}

export function isIncomingP2p(message: { id?: string; clientMsgId?: string | null }): boolean {
  return (
    String(message.id || '').startsWith('recv_') ||
    String(message.clientMsgId || '').startsWith('recv_')
  );
}

export function formatBytes(n: number): string {
  if (!n || n < 0) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
}
