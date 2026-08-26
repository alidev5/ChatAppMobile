import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../state/SessionContext';
import { useChat } from '../state/ChatContext';
import { api } from '../api/endpoints';
import { onP2pSignal, waitUntilSocketConnected } from '../socket';
import { useToast } from '../../components/Toast';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useThemedStyles } from '../../ThemeContext';
import {
  acceptIncoming as acceptIncomingEngine,
  cancelP2pTransfer,
  handleP2pSignal,
  rejectIncoming as rejectIncomingEngine,
  setP2pHandlers,
  setP2pIceServers,
  startP2pSend,
} from './engine';
import type { P2pIncoming, P2pProgress, P2pSignal } from './types';
import { formatBytes } from './types';
import { composerNoticeFor, getCachedGate, watchMessagingGate } from '../chat/messagingGate';

type P2pContextValue = {
  incoming: P2pIncoming | null;
  progress: P2pProgress | null;
  sendDirect: (opts: {
    conversationId: string;
    localUri: string;
    fileName: string;
    mime: string;
    size: number;
  }) => Promise<void>;
};

const P2pContext = createContext<P2pContextValue | null>(null);

export function P2pProvider({ children }: { children: React.ReactNode }) {
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  const { conversations, recordP2pFile, applyTransferProgress, beginP2pReceive, failActiveP2p } = useChat();
  const { showToast } = useToast();
  const [incoming, setIncoming] = useState<P2pIncoming | null>(null);
  const [progress, setProgress] = useState<P2pProgress | null>(null);
  const acceptingRef = useRef(false);
  const conversationsRef = useRef(conversations);
  conversationsRef.current = conversations;
  const incomingRef = useRef(incoming);
  incomingRef.current = incoming;
  const progressRef = useRef(progress);
  progressRef.current = progress;

  useEffect(() => {
    const ghostUi = () => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        return require('../ghost/p2pBridge').getGhostP2pUi() as {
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
        } | null;
      } catch {
        return null;
      }
    };
    const isGhostConv = (conversationId?: string | null) => {
      try {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const { ghostRoomId } = require('../ghost/socket') as { ghostRoomId: () => string | null };
        const id = ghostRoomId();
        return !!(id && conversationId && String(conversationId) === String(id));
      } catch {
        return false;
      }
    };

    setP2pHandlers({
      onIncoming: req => {
        if (isGhostConv(req.conversationId)) {
          ghostUi()?.onIncoming(req);
          return;
        }
        if (!user) return;
        const other =
          conversationsRef.current.find(c => c.id === req.conversationId)?.otherUsername || '';
        const gate = getCachedGate(user.id, other);
        if (gate && !gate.canMessage) {
          rejectIncomingEngine();
          return;
        }
        acceptingRef.current = false;
        setIncoming(req);
      },
      onIncomingCleared: () => {
        ghostUi()?.onIncomingCleared();
        setIncoming(null);
      },
      onProgress: p => {
        if (isGhostConv(p.conversationId)) {
          ghostUi()?.onProgress(p);
          return;
        }
        if (!user) return;
        setProgress(p);
        applyTransferProgress(p);
      },
      onComplete: info => {
        if (isGhostConv(info.conversationId)) {
          ghostUi()?.onComplete(info);
          setProgress(null);
          return;
        }
        if (!user) return;
        setProgress(null);
        void recordP2pFile(info).catch(() => {
          showToast('Saved on this phone', 'Chat bubble could not update', 'danger');
        });
        showToast(
          info.direction === 'send' ? 'Sent directly' : 'Saved to your phone',
          info.fileName,
          'success'
        );
      },
      onError: message => {
        const g = ghostUi();
        if (g) {
          g.onError(message);
          setProgress(null);
          setIncoming(null);
          return;
        }
        if (!user) return;
        setProgress(null);
        setIncoming(null);
        failActiveP2p();
        showToast('Direct transfer failed', message, 'danger');
      },
      onCancelled: () => {
        const g = ghostUi();
        if (g) {
          g.onCancelled();
          setProgress(null);
          setIncoming(null);
          return;
        }
        setProgress(null);
        setIncoming(null);
        if (user) failActiveP2p();
      },
    });

    const unsub = onP2pSignal(data => {
      void handleP2pSignal(data as P2pSignal);
    });

    if (user) {
      api
        .getIceServers()
        .then(res => setP2pIceServers(res.iceServers))
        .catch(() => {});
    }

    return () => {
      unsub();
      setP2pHandlers(null);
    };
  }, [user, recordP2pFile, showToast, applyTransferProgress, failActiveP2p]);

  useEffect(() => {
    if (!user) return undefined;
    return watchMessagingGate((username, gate) => {
      if (gate.canMessage) return;
      const name = username.trim().toLowerCase();
      const matchesPeer = (conversationId?: string | null) => {
        if (!conversationId) return false;
        const other = conversationsRef.current.find(c => c.id === conversationId)?.otherUsername;
        return String(other || '').trim().toLowerCase() === name;
      };
      if (
        matchesPeer(incomingRef.current?.conversationId) ||
        matchesPeer(progressRef.current?.conversationId)
      ) {
        cancelP2pTransfer();
        failActiveP2p();
      }
    });
  }, [user, failActiveP2p]);

  const sendDirect = useCallback(
    async (opts: {
      conversationId: string;
      localUri: string;
      fileName: string;
      mime: string;
      size: number;
    }) => {
      const other =
        conversationsRef.current.find(c => c.id === opts.conversationId)?.otherUsername || '';
      const gate = getCachedGate(user?.id, other);
      if (gate && !gate.canMessage) {
        throw new Error(composerNoticeFor(gate) || "You can't message this person.");
      }
      const live = await waitUntilSocketConnected();
      if (!live) {
        throw new Error('Could not reach them. Stay in the app and try again.');
      }
      await startP2pSend(opts);
    },
    [user]
  );

  const incomingName =
    conversations.find(c => c.id === incoming?.conversationId)?.otherUsername || 'Someone';

  const value = useMemo(
    () => ({ incoming, progress, sendDirect }),
    [incoming, progress, sendDirect]
  );

  return (
    <P2pContext.Provider value={value}>
      {children}
      <Modal
        visible={!!incoming}
        transparent
        animationType="fade"
        onRequestClose={() => {
          if (acceptingRef.current) return;
          rejectIncomingEngine();
        }}>
        <View style={styles.backdrop}>
          <View style={styles.card}>
            <Text style={styles.title}>Incoming file</Text>
            <Text style={styles.body}>
              @{incomingName} wants to send {incoming?.fileName || 'a file'}
              {incoming?.size ? ` (${formatBytes(incoming.size)})` : ''} directly.
            </Text>
            <Text style={styles.hint}>Both of you must stay in the app until it finishes.</Text>
            <View style={styles.row}>
              <Pressable
                onPress={rejectIncomingEngine}
                style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && { opacity: 0.7 }]}>
                <Text style={styles.btnGhostText}>Decline</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  const req = incoming;
                  acceptingRef.current = true;
                  void acceptIncomingEngine();
                  if (req) beginP2pReceive(req);
                }}
                style={({ pressed }) => [styles.btn, styles.btnPrimary, pressed && { opacity: 0.85 }]}>
                <Text style={styles.btnPrimaryText}>Accept</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </P2pContext.Provider>
  );
}

export function useP2p(): P2pContextValue {
  const ctx = useContext(P2pContext);
  if (!ctx) throw new Error('useP2p must be used inside P2pProvider');
  return ctx;
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    backgroundColor: c.surface,
    borderRadius: radius.xl,
    padding: spacing.xl,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: c.textPrimary,
    marginBottom: spacing.sm,
  },
  body: {
    fontSize: 15,
    color: c.textSecondary,
    lineHeight: 22,
  },
  hint: {
    marginTop: spacing.sm,
    fontSize: 13,
    color: c.textMuted,
  },
  row: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  btn: {
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: radius.md,
  },
  btnGhost: {
    backgroundColor: c.background,
  },
  btnGhostText: {
    fontWeight: '600',
    color: c.textSecondary,
  },
  btnPrimary: {
    backgroundColor: c.primary,
  },
  btnPrimaryText: {
    fontWeight: '700',
    color: '#fff',
  },
});
}
