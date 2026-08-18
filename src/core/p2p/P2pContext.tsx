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
import { isSocketConnected, onP2pSignal } from '../socket';
import { useToast } from '../../components/Toast';
import { colors, radius, spacing } from '../../theme';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  acceptIncoming as acceptIncomingEngine,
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
  const { user } = useSession();
  const { conversations, recordP2pFile, applyTransferProgress, beginP2pReceive } = useChat();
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
          showToast('Saved locally', 'Could not post the chat bubble', 'danger');
        });
        showToast(
          info.direction === 'send' ? 'Sent directly' : 'Saved to your phone',
          info.fileName,
          'success'
        );
      },
      onError: message => {
        setProgress(null);
        showToast('Direct transfer failed', message, 'danger');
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
  }, [user, recordP2pFile, showToast, applyTransferProgress]);

  const sendDirect = useCallback(
    async (opts: {
      conversationId: string;
      localUri: string;
      fileName: string;
      mime: string;
      size: number;
    }) => {
      if (!isSocketConnected()) {
        throw new Error('Direct send needs a live connection. Stay in the app and try again.');
      }
      await startP2pSend(opts);
    },
    []
  );

  const incomingName =
    conversations.find(c => c.id === incoming?.conversationId)?.otherUsername || 'Someone';
  const insets = useSafeAreaInsets();
  const pct =
    progress && progress.total > 0
      ? Math.min(100, Math.round((progress.sent / progress.total) * 100))
      : 0;

  const value = useMemo(
    () => ({ incoming, progress, sendDirect }),
    [incoming, progress, sendDirect]
  );

  return (
    <P2pContext.Provider value={value}>
      {children}
      {progress ? (
        <View pointerEvents="none" style={[styles.progressHost, { bottom: insets.bottom + 12 }]}>
          <View style={styles.progressCard}>
            <Text style={styles.progressTitle} numberOfLines={1}>
              {progress.direction === 'send' ? 'Sending directly' : 'Receiving'} · {progress.fileName}
            </Text>
            <View style={styles.progressTrack}>
              <View style={[styles.progressFill, { width: `${pct}%` }]} />
            </View>
            <Text style={styles.progressMeta}>
              {formatBytes(progress.sent)}
              {progress.total ? ` / ${formatBytes(progress.total)}` : ''} · {pct}%
            </Text>
          </View>
        </View>
      ) : null}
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
                onPress={rejectIncomingEngine}
                style={({ pressed }) => [styles.btn, styles.btnGhost, pressed && { opacity: 0.7 }]}>
                <Text style={styles.btnGhostText}>Decline</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  const req = incoming;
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

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.45)',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.xl,
    padding: spacing.xl,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  body: {
    fontSize: 15,
    color: colors.textSecondary,
    lineHeight: 22,
  },
  hint: {
    marginTop: spacing.sm,
    fontSize: 13,
    color: colors.textMuted,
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
    backgroundColor: colors.background,
  },
  btnGhostText: {
    fontWeight: '600',
    color: colors.textSecondary,
  },
  btnPrimary: {
    backgroundColor: colors.primary,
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
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    padding: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  progressTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textPrimary,
    marginBottom: spacing.sm,
  },
  progressTrack: {
    height: 6,
    borderRadius: 3,
    backgroundColor: colors.primarySoft,
    overflow: 'hidden',
  },
  progressFill: {
    height: 6,
    backgroundColor: colors.primary,
  },
  progressMeta: {
    marginTop: 6,
    fontSize: 12,
    color: colors.textMuted,
  },
});
