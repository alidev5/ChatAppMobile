import type { P2pIncoming, P2pProgress } from '../p2p/types';

type GhostP2pUi = {
  onIncoming: (req: P2pIncoming) => void;
  onIncomingCleared: () => void;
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
  onCancelled: () => void;
};

let ui: GhostP2pUi | null = null;

export function setGhostP2pUi(next: GhostP2pUi | null): void {
  ui = next;
}

export function getGhostP2pUi(): GhostP2pUi | null {
  return ui;
}
