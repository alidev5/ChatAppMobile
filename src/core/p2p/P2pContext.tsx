import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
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
  getIncoming,
  handleP2pSignal,
  rejectIncoming as rejectIncomingEngine,
  setP2pHandlers,
  setP2pIceServers,
  startP2pSend,
} from './engine';
import type { P2pIncoming, P2pProgress, P2pSignal } from './types';
import { formatBytes } from './types';

type P2pContextValue = {
  incoming: P2pIncoming | null;
  progress: P2pProgress | null;
  cancelTransfer: (transferId?: string) => void;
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

  useEffect(() => {
    if (!user) {
      setP2pHandlers(null);
      setIncoming(null);
      setProgress(null);
      return;
    }

    setP2pHandlers({
      onIncoming: req => setIncoming(req),
      onIncomingCleared: () => setIncoming(null),
      onProgress: p => {
        setProgress(p);
        applyTransferProgress(p);
      },
      onComplete: info => {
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
        setProgress(null);
        setIncoming(null);
        failActiveP2p(message);
        if (!/cancel/i.test(message)) {
          showToast('Direct transfer failed', message, 'danger');
        }
      },
      onDecline: () => {
        setProgress(null);
        setIncoming(null);
        failActiveP2p('They declined');
      },
      onCancelled: () => {
        setProgress(null);
        setIncoming(null);
        failActiveP2p('Cancelled');
      },
    });

    const unsub = onP2pSignal(data => {
      void handleP2pSignal(data as P2pSignal);
    });

    api
      .getIceServers()
      .then(res => setP2pIceServers(res.iceServers))
      .catch(() => {});

    return () => {
      unsub();
      setP2pHandlers(null);
    };
  }, [user, recordP2pFile, showToast, applyTransferProgress, failActiveP2p]);

  const sendDirect = useCallback(
    async (opts: {
      conversationId: string;
      localUri: string;
      fileName: string;
      mime: string;
      size: number;
    }) => {
      const live = await waitUntilSocketConnected();
      if (!live) {
        throw new Error('Could not reach them. Stay in the app and try again.');
      }
      await startP2pSend(opts);
    },
    []
  );

  const cancelTransfer = useCallback((transferId?: string) => {
    cancelP2pTransfer(transferId);
  }, []);

  const incomingName =
    conversations.find(c => c.id === incoming?.conversationId)?.otherUsername || 'Someone';

  const value = useMemo(
    () => ({ incoming, progress, sendDirect, cancelTransfer }),
    [incoming, progress, sendDirect, cancelTransfer]
  );

  return (
    <P2pContext.Provider value={value}>
      {children}
      <Modal
        visible={!!incoming}
        transparent
        animationType="fade"
        onRequestClose={rejectIncomingEngine}>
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
                onPress={() => {
                  const req = getIncoming();
                  if (req) cancelP2pTransfer(req.transferId);
                }}
                style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && { opacity: 0.7 }]}>
                <Text style={styles.btnGhostText}>Cancel</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  const req = incoming;
                  void (async () => {
                    await acceptIncomingEngine();
                    if (req) beginP2pReceive(req);
                  })();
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
  progressHost: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
  },
  progressCard: {
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  progressTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: c.textPrimary,
    marginBottom: spacing.sm,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: c.primarySoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: 6,
    backgroundColor: c.primary,
  },
  progressRow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  progressMeta: {
    flex: 1,
    fontSize: 12,
    color: c.textMuted,
  },
  cancelBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: radius.md,
    backgroundColor: c.background,
  },
  cancelText: {
    fontSize: 13,
    fontWeight: '700',
    color: c.textSecondary,
  },
});
}
