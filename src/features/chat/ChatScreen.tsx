import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
  Clipboard,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
  PanResponder,
  PermissionsAndroid,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import {
  pick,
  keepLocalCopy,
  types,
  errorCodes,
  isErrorWithCode,
} from '@react-native-documents/picker';
import { useChat, LocalMessage } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { p2pTransferIdFromUrl, isIncomingP2p } from '../../core/p2p/types';
import { cancelP2pTransfer } from '../../core/p2p/engine';
import { ReceiptTicks } from '../../core/chat/ticks';
import {
  composerNoticeFor,
  getCachedGate,
  hydrateMessagingCache,
  watchMessagingGate,
  writeGateFromDb,
  type MessagingGate,
} from '../../core/chat/messagingGate';
import { loadAccountCache, loadConvMessages } from '../../core/offline/localDb';
import { api, ChatMessage, QuotedReply } from '../../core/api/endpoints';
import {
  isSocketConnected,
  onSocketConnect,
  onTyping,
  sendTyping,
  waitUntilSocketConnected,
} from '../../core/socket';
import { useIsFocused } from '@react-navigation/native';
import { usePeerPresence } from '../../core/presence';
import { Avatar } from '../../components/ui';
import { CheckCircle } from '../../components/CheckCircle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import {
  CameraIcon,
  ChevronLeftIcon,
  CloseIcon,
  CopyIcon,
  DirectIcon,
  ReplyIcon,
  FileIcon,
  LockIcon,
  MoreIcon,
  PhotoIcon,
  PlusIcon,
  SendIcon,
  TrashIcon,
  VideoIcon,
} from '../../components/icons';
import { setForegroundSurface, takePrefetchedChatMessage } from '../../core/push/fcm';
import { useToast } from '../../components/Toast';
import { LinkedText } from '../../components/LinkedText';
import { joinCopiedMessages } from '../../core/chat/copyText';
import { unwrapStoredText } from '../../core/e2e/box';
import {
  saveMediaToPhone,
  isSavedToPhone,
  guessMime,
  displayMediaUri,
  isUnlockingMedia,
} from '../../core/media/saveToDevice';
import { radius, spacing, type ColorTokens } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';
import { MediaViewer, OpeningOverlay, openDocument, isVisualMedia } from './MediaViewer';

function useChatStyles() {
  return useThemedStyles(makeChatStyles);
}

function formatClock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function formatLastSeen(iso: string | null): string {
  if (!iso) return 'Offline';
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) {
    return `last seen today at ${formatClock(iso)}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) {
    return `last seen yesterday at ${formatClock(iso)}`;
  }
  return `last seen ${date.toLocaleDateString([], { month: 'short', day: 'numeric' })}`;
}

function mediaUri(message: LocalMessage): string | null {
  return displayMediaUri(message);
}

function clampProgress(ratio?: number): number {
  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio <= 0) return 0;
  return ratio > 1 ? 1 : ratio;
}

function progressPct(ratio?: number): number {
  return Math.round(clampProgress(ratio) * 100);
}

function transferVerb(message: LocalMessage, isMine?: boolean): 'Sending' | 'Receiving' | 'Unlocking' {
  if (isUnlockingMedia(message)) return 'Unlocking';
  if (isIncomingP2p(message)) return 'Receiving';
  return isMine ? 'Sending' : 'Receiving';
}

function ProgressLine({
  ratio,
  color,
  trackColor,
}: {
  ratio?: number;
  color?: string;
  trackColor?: string;
}) {
  const pct = progressPct(ratio);
  const styles = useChatStyles();
  return (
    <View style={[styles.progressTrack, trackColor ? { backgroundColor: trackColor } : null]}>
      <View style={[styles.progressFill, { width: `${pct}%`, backgroundColor: color || '#fff' }]} />
    </View>
  );
}

function TypingDots() {
  const styles = useChatStyles();
  const colors = useColors();
  const a = useRef(new Animated.Value(0)).current;
  const b = useRef(new Animated.Value(0)).current;
  const c = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const bounce = (v: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(v, { toValue: 1, duration: 260, useNativeDriver: true }),
          Animated.timing(v, { toValue: 0, duration: 260, useNativeDriver: true }),
        ])
      );
    const loops = [bounce(a, 0), bounce(b, 140), bounce(c, 280)];
    loops.forEach(loop => loop.start());
    return () => loops.forEach(loop => loop.stop());
  }, [a, b, c]);

  const dotStyle = (v: Animated.Value) => ({
    backgroundColor: colors.textMuted,
    opacity: v.interpolate({ inputRange: [0, 1], outputRange: [0.35, 1] }),
    transform: [
      {
        translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -5] }),
      },
    ],
  });

  return (
    <View style={styles.typingRow}>
      <View style={[styles.bubble, styles.bubbleTheirs, styles.typingBubble]}>
        <Animated.View style={[styles.typingDot, dotStyle(a)]} />
        <Animated.View style={[styles.typingDot, dotStyle(b)]} />
        <Animated.View style={[styles.typingDot, dotStyle(c)]} />
      </View>
    </View>
  );
}

/** Requests CAMERA on Android; iOS handles the prompt automatically via Info.plist. */
async function ensureCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
    if (already) return true;
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
      title: 'Camera permission',
      message: 'Allow camera access to take photos to send in chat.',
      buttonPositive: 'Allow',
      buttonNegative: 'Deny',
    });
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

type Row =
  | { type: 'message'; message: LocalMessage; isMine: boolean; isFirstOfGroup: boolean }
  | { type: 'day'; label: string; key: string };

function buildRows(messages: LocalMessage[], myId: string | undefined): Row[] {
  const rows: Row[] = [];
  let lastDay = '';
  let lastSender = '';
  for (const message of messages) {
    const day = new Date(message.createdAt).toDateString();
    if (day !== lastDay) {
      rows.push({ type: 'day', label: dayLabel(message.createdAt), key: `day-${day}` });
      lastDay = day;
      lastSender = '';
    }
    const isMine =
      !isIncomingP2p(message) && String(message.senderId) === String(myId);
    rows.push({
      type: 'message',
      message,
      isMine,
      isFirstOfGroup: message.senderId !== lastSender,
    });
    lastSender = message.senderId;
  }
  // Inverted list renders bottom-up.
  return rows.reverse();
}

function quoteFromMessage(
  message: LocalMessage,
  myId: string | undefined,
  myUsername: string,
  otherUsername: string
): QuotedReply {
  const mine = String(message.senderId) === String(myId);
  let preview = 'Message';
  if (message.deletedAt) preview = 'Deleted message';
  else if (message.type === 'image') preview = 'Photo';
  else if (message.type === 'video') preview = 'Video';
  else if (message.type === 'file') preview = message.mediaName || 'File';
  else preview = String(unwrapStoredText(message.content) || '').replace(/\s+/g, ' ').trim() || 'Message';
  return {
    messageId: message.id,
    senderUsername: mine ? myUsername : otherUsername,
    type: message.type || 'text',
    preview: preview.slice(0, 200),
  };
}

function QuoteBlock({
  replyTo,
  isMine,
  myUsername,
  onPress,
}: {
  replyTo: QuotedReply;
  isMine: boolean;
  myUsername?: string;
  onPress?: () => void;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const quotingSelf = replyTo.senderUsername === 'You' || (!!myUsername && replyTo.senderUsername === myUsername);
  const name = quotingSelf ? 'You' : replyTo.senderUsername;
  const barColor = quotingSelf
    ? isMine
      ? 'rgba(255,255,255,0.9)'
      : colors.success
    : isMine
      ? '#C4C2FF'
      : colors.primary;
  const nameColor = quotingSelf
    ? isMine
      ? '#fff'
      : colors.success
    : isMine
      ? '#E8E7FF'
      : colors.primary;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      style={[styles.quoteBox, isMine ? styles.quoteMine : styles.quoteTheirs]}>
      <View style={[styles.quoteBar, { backgroundColor: barColor }]} />
      <View style={{ flex: 1 }}>
        <Text style={[styles.quoteName, { color: nameColor }]} numberOfLines={1}>
          {name}
        </Text>
        <Text
          style={[styles.quotePreview, isMine ? styles.quotePreviewMine : styles.quotePreviewTheirs]}
          numberOfLines={2}>
          {replyTo.preview}
        </Text>
      </View>
    </Pressable>
  );
}

function SwipeToReply({
  enabled,
  onReply,
  children,
}: {
  enabled: boolean;
  onReply: () => void;
  children: React.ReactNode;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const tx = useRef(new Animated.Value(0)).current;
  const onReplyRef = useRef(onReply);
  onReplyRef.current = onReply;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const pan = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        enabledRef.current && g.dx > 12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.35,
      onPanResponderMove: (_, g) => {
        tx.setValue(Math.max(0, Math.min(g.dx, 72)));
      },
      onPanResponderRelease: (_, g) => {
        if (g.dx > 48 || g.vx > 0.55) onReplyRef.current();
        Animated.spring(tx, { toValue: 0, useNativeDriver: true, friction: 7 }).start();
      },
      onPanResponderTerminate: () => {
        Animated.spring(tx, { toValue: 0, useNativeDriver: true, friction: 7 }).start();
      },
    })
  ).current;
  const iconOpacity = tx.interpolate({
    inputRange: [0, 28, 52],
    outputRange: [0, 0.55, 1],
    extrapolate: 'clamp',
  });
  if (!enabled) return <>{children}</>;
  return (
    <View>
      <Animated.View style={[styles.swipeReplyIcon, { opacity: iconOpacity }]} pointerEvents="none">
        <ReplyIcon color={colors.primary} size={18} />
      </Animated.View>
      <Animated.View style={{ transform: [{ translateX: tx }] }} {...pan.panHandlers}>
        {children}
      </Animated.View>
    </View>
  );
}

function BubbleStamp({
  isMine,
  timeLabel,
  edited,
  showTicks,
  status,
  pending,
  failed,
}: {
  isMine: boolean;
  timeLabel: string;
  edited?: boolean;
  showTicks: boolean;
  status?: LocalMessage['status'];
  pending?: boolean;
  failed?: boolean;
}) {
  const styles = useChatStyles();
  return (
    <View style={styles.bubbleStamp}>
      {edited ? (
        <Text style={[styles.editedLabel, isMine && styles.editedLabelMine]}>edited</Text>
      ) : null}
      <Text style={[styles.bubbleMeta, isMine ? styles.bubbleMetaMine : styles.bubbleMetaTheirs]}>
        {timeLabel}
      </Text>
      {showTicks ? (
        <ReceiptTicks
          status={status}
          pending={pending}
          failed={failed}
          size={13}
          onDark={isMine}
        />
      ) : null}
    </View>
  );
}

function ChipDownloadButton({
  message,
  light,
}: {
  message: LocalMessage;
  light?: boolean;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const { showToast } = useToast();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(() => isSavedToPhone(message));
  if (message.pending || message.uploading || message.failed || isUnlockingMedia(message)) {
    return null;
  }

  return (
    <Pressable
      onPress={async e => {
        e.stopPropagation?.();
        if (saving) return;
        if (saved) {
          showToast('Already saved', 'This file is already on your phone', 'info');
          return;
        }
        setSaving(true);
        try {
          const result = await saveMediaToPhone(message);
          setSaved(true);
          showToast('Saved', `Saved to ${result.folderLabel}`, 'success');
        } catch (err) {
          showToast(
            'Could not save',
            err instanceof Error ? err.message : 'Try again',
            'danger'
          );
        } finally {
          setSaving(false);
        }
      }}
      hitSlop={8}
      style={[styles.chipDownload, light && styles.chipDownloadLight]}>
      {saving ? (
        <ActivityIndicator color={light ? '#fff' : colors.primary} size="small" />
      ) : (
        <Text style={[styles.chipDownloadGlyph, light && { color: '#fff' }]}>
          {saved ? '✓' : '↓'}
        </Text>
      )}
    </Pressable>
  );
}

function MediaThumb({
  message,
  onRetry,
  onOpen,
  onLongPress,
  onCancel,
  canRetry,
  isMine,
}: {
  message: LocalMessage;
  onRetry: () => void;
  onOpen: () => void;
  onLongPress?: () => void;
  onCancel?: () => void;
  canRetry?: boolean;
  isMine?: boolean;
}) {
  const styles = useChatStyles();
  const uri =
    isIncomingP2p(message) && (message.pending || message.uploading)
      ? null
      : mediaUri(message);
  const isVideo = message.type === 'video' || (message.mediaMimeType || '').startsWith('video/');
  const showSpinner = !!(message.pending || message.uploading || isUnlockingMedia(message));
  const showRetry = !!message.failed && canRetry === true;
  const ratio = clampProgress(message.uploadProgress);
  const verb = transferVerb(message, isMine);
  const isDirect = !!p2pTransferIdFromUrl(message.mediaUrl);

  if (!uri && !showSpinner && !showRetry) return null;

  return (
    <Pressable
      onPress={() => {
        if (showRetry) {
          onRetry();
          return;
        }
        if (showSpinner) return;
        onOpen();
      }}
      onLongPress={onLongPress}
      delayLongPress={350}
      style={styles.mediaWrap}>
      {uri ? (
        <Image key={uri} source={{ uri }} style={styles.mediaImage} resizeMode="cover" />
      ) : (
        <View style={styles.mediaImage} />
      )}
      {isVideo && !showSpinner && !showRetry ? (
        <View style={styles.playOverlay} pointerEvents="none">
          <View style={styles.playCircle}>
            <Text style={styles.playIcon}>▶</Text>
          </View>
        </View>
      ) : null}
      {showSpinner ? (
        <View style={styles.mediaOverlay}>
          <Text style={styles.progressPct}>
            {verb} · {progressPct(ratio)}%
          </Text>
          <ProgressLine ratio={ratio} />
          {isDirect && onCancel ? (
            <Pressable
              onPress={e => {
                e.stopPropagation?.();
                onCancel();
              }}
              hitSlop={8}
              style={styles.directCancelBtn}>
              <Text style={styles.directCancelText}>Cancel</Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      {showRetry ? (
        <View style={styles.mediaOverlay}>
          <Text style={styles.retryOverlayText}>Tap to retry</Text>
        </View>
      ) : null}
      {!showSpinner && !showRetry && uri && !isMine ? (
        <View style={styles.mediaDownloadWrap} pointerEvents="box-none">
          <ChipDownloadButton message={message} light />
        </View>
      ) : null}
    </Pressable>
  );
}

function FileChip({
  message,
  isMine,
  onOpen,
  onRetry,
  onLongPress,
  onCancel,
  allowRetry,
}: {
  message: LocalMessage;
  isMine: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onLongPress?: () => void;
  onCancel?: () => void;
  allowRetry?: boolean;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const canRetry = isMine && !!message.failed && allowRetry === true;
  const unlocking = isUnlockingMedia(message);
  const verb = transferVerb(message, isMine);
  const transferring = !!(message.pending || message.uploading || unlocking);
  const isDirect = !!p2pTransferIdFromUrl(message.mediaUrl);
  return (
    <Pressable
      onPress={() => {
        if (canRetry) {
          onRetry();
          return;
        }
        if (message.pending || message.uploading || unlocking) return;
        onOpen();
      }}
      onLongPress={onLongPress}
      delayLongPress={350}
      style={[styles.fileChip, isMine ? styles.fileChipMine : styles.fileChipTheirs]}>
      <View style={[styles.fileIconWrap, isMine && styles.fileIconWrapMine]}>
        <Text style={styles.fileIconText}>📄</Text>
      </View>
      <View style={{ flex: 1 }}>
        <Text
          style={isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs}
          numberOfLines={2}>
          {message.mediaName || 'File'}
        </Text>
        {transferring ? (
          <View style={{ marginTop: 8 }}>
            <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>
              {verb}
              {message.pending || message.uploading
                ? ` · ${progressPct(message.uploadProgress)}%`
                : ''}
            </Text>
            <ProgressLine
              ratio={message.uploadProgress}
              color={isMine ? '#fff' : colors.primary}
              trackColor={isMine ? 'rgba(255,255,255,0.35)' : colors.primarySoft}
            />
            {isDirect && onCancel ? (
              <Pressable onPress={onCancel} hitSlop={8} style={styles.fileCancelBtn}>
                <Text style={isMine ? styles.fileCancelTextMine : styles.fileCancelText}>
                  Cancel
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : p2pTransferIdFromUrl(message.mediaUrl) ? (
          <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>
            {isMine ? 'Sent directly' : 'Received directly'}
          </Text>
        ) : null}
        {canRetry ? <Text style={styles.fileRetry}>Tap to retry</Text> : null}
      </View>
      {!isMine ? <ChipDownloadButton message={message} light={isMine} /> : null}
    </Pressable>
  );
}

export function ChatScreen({
  conversationId,
  otherUsername,
  focusMessageId,
  onBack,
}: {
  conversationId: string;
  otherUsername: string;
  focusMessageId?: string;
  onBack: () => void;
}) {
  const { user } = useSession();
  const colors = useColors();
  const styles = useChatStyles();
  const { showToast } = useToast();
  const {
    conversations,
    messagesFor,
    loadMessages,
    ingestIncomingMessage,
    pullMessage,
    loadOlderMessages,
    send,
    sendLocalMedia,
    retry,
    acknowledgeMessages,
    editMessage,
    deleteMessage,
    hideMessages,
    clearConversation,
    sendDirectMedia,
    setActiveConversation,
  } = useChat();
  const otherUserId = conversations.find(c => c.id === conversationId)?.otherUserId;
  const { online, lastSeenAt, reachable } = usePeerPresence(otherUserId, otherUsername);
  const chatFocused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const cachedGate = getCachedGate(user?.id, otherUsername);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [isBlocked, setIsBlocked] = useState(
    !!(cachedGate && (cachedGate.blockedByMe || cachedGate.blockedByThem))
  );
  const [blockedByMe, setBlockedByMe] = useState(cachedGate?.blockedByMe ?? false);
  const [canMessage, setCanMessage] = useState<boolean | null>(
    cachedGate ? cachedGate.canMessage : null
  );
  const [composerNotice, setComposerNotice] = useState<string | null>(
    cachedGate ? composerNoticeFor(cachedGate) : null
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteSheetOpen, setDeleteSheetOpen] = useState(false);
  const [confirmKind, setConfirmKind] = useState<'clear' | 'block' | 'unblock' | 'unfriend' | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ChatMessage[]>([]);
  const [viewerMessage, setViewerMessage] = useState<LocalMessage | null>(null);
  const [openingFile, setOpeningFile] = useState(false);
  const [replyTo, setReplyTo] = useState<QuotedReply | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const listRef = useRef<FlatList<Row>>(null);
  const highlightAnim = useRef(new Animated.Value(0)).current;
  const inputRef = useRef<TextInput>(null);
  const hasMoreRef = useRef(true);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTypingClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);
  const searchPoolRef = useRef<LocalMessage[]>([]);

  const messages = messagesFor(conversationId);
  const rows = buildRows(messages, user?.id);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const selectionMode = selectedIds.length > 0;

  const selectedMessages = useMemo(
    () => messages.filter(m => selectedIds.includes(m.id)),
    [messages, selectedIds]
  );
  // Computed locally (not from the server flag) so freshly sent messages get
  // the option immediately; the server still enforces sender + window.
  const DELETE_FOR_EVERYONE_WINDOW_MS = 48 * 60 * 60 * 1000;
  const canDeleteEveryoneAll =
    selectedMessages.length > 0 &&
    selectedMessages.every(
      m =>
        String(m.senderId) === String(user?.id) &&
        !m.deletedAt &&
        Date.now() - new Date(m.createdAt).getTime() <= DELETE_FOR_EVERYONE_WINDOW_MS
    );
  const canEditSingle =
    selectedMessages.length === 1 &&
    String(selectedMessages[0].senderId) === String(user?.id) &&
    selectedMessages[0].type === 'text' &&
    !selectedMessages[0].deletedAt;

  useEffect(() => {
    setReplyTo(null);
    setHighlightId(null);
    setEditingMessageId(null);
    const cached = getCachedGate(user?.id, otherUsername);
    if (cached) {
      setCanMessage(cached.canMessage);
      setBlockedByMe(cached.blockedByMe);
      setIsBlocked(cached.blockedByMe || cached.blockedByThem);
      setComposerNotice(composerNoticeFor(cached));
    } else {
      setCanMessage(null);
      setBlockedByMe(false);
      setIsBlocked(false);
      setComposerNotice(null);
    }
  }, [conversationId, otherUsername, user?.id]);

  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      setAppActive(state === 'active');
    });
    return () => sub.remove();
  }, []);

  const chatOnScreen = chatFocused && appActive;

  useEffect(() => {
    if (!chatOnScreen) {
      setActiveConversation(null);
      return;
    }
    setForegroundSurface('chat');
    setActiveConversation(conversationId);
    return () => setActiveConversation(null);
  }, [chatOnScreen, conversationId, setActiveConversation]);

  useEffect(() => {
    if (!chatOnScreen) return;
    void (async () => {
      const stashed = await takePrefetchedChatMessage(conversationId);
      if (stashed) ingestIncomingMessage(stashed);
      if (focusMessageId) await pullMessage(focusMessageId);
      await loadMessages(conversationId).catch(() => {});
    })();
    return onSocketConnect(() => {
      loadMessages(conversationId).catch(() => {});
    });
  }, [chatOnScreen, conversationId, focusMessageId, ingestIncomingMessage, loadMessages, pullMessage]);

  useEffect(() => {
    if (!chatOnScreen) return;
    acknowledgeMessages(conversationId, messages);
  }, [chatOnScreen, conversationId, messages, acknowledgeMessages]);

  // Auto-dismiss error toasts so they don't linger.
  useEffect(() => {
    if (!sendError) return undefined;
    const id = setTimeout(() => setSendError(null), 3000);
    return () => clearTimeout(id);
  }, [sendError]);

  const applyGate = useCallback((gate: MessagingGate) => {
    setCanMessage(gate.canMessage);
    setBlockedByMe(gate.blockedByMe);
    setIsBlocked(gate.blockedByMe || gate.blockedByThem);
    setComposerNotice(composerNoticeFor(gate));
  }, []);

  const refreshMessaging = useCallback(async () => {
    try {
      const status = await api.getMessagingStatus(otherUsername);
      const gate: MessagingGate = {
        canMessage: status.canMessage,
        blockedByMe: status.blockedByMe,
        blockedByThem: status.blockedByThem,
      };
      applyGate(gate);
      if (user) await writeGateFromDb(user.id, status);
    } catch {
      // keep last known local copy of the database state
    }
  }, [otherUsername, applyGate, user]);

  useEffect(() => {
    const cached = getCachedGate(user?.id, otherUsername);
    if (cached?.canMessage) return;
    void refreshMessaging();
  }, [refreshMessaging, user?.id, otherUsername]);

  useEffect(() => {
    return watchMessagingGate((username, gate) => {
      if (username.trim().toLowerCase() !== otherUsername.trim().toLowerCase()) return;
      applyGate(gate);
    });
  }, [otherUsername, applyGate]);

  useEffect(() => {
    if (!user || getCachedGate(user.id, otherUsername)) return;
    void loadAccountCache(user.id).then(account => {
      if (!account) return;
      hydrateMessagingCache(user.id, account);
      const gate = getCachedGate(user.id, otherUsername);
      if (gate) applyGate(gate);
    });
  }, [user, otherUsername, applyGate]);

  // Typing indicator from peer.
  useEffect(() => {
    return onTyping(
      data => {
        if (data.conversationId !== conversationId) return;
        setPeerTyping(true);
        if (peerTypingClearRef.current) clearTimeout(peerTypingClearRef.current);
        peerTypingClearRef.current = setTimeout(() => setPeerTyping(false), 4000);
      },
      data => {
        if (data.conversationId !== conversationId) return;
        setPeerTyping(false);
      }
    );
  }, [conversationId]);

  // When the realtime socket isn't available (serverless backend),
  // poll for new messages while this chat is open.
  useEffect(() => {
    if (!chatOnScreen) return;
    const interval = setInterval(() => {
      if (!isSocketConnected()) {
        loadMessages(conversationId).catch(() => {});
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [chatOnScreen, conversationId, loadMessages]);

  useEffect(() => {
    return () => {
      if (isTypingRef.current) sendTyping(conversationId, false);
      if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
      if (peerTypingClearRef.current) clearTimeout(peerTypingClearRef.current);
    };
  }, [conversationId]);

  const onEndReached = useCallback(async () => {
    if (loadingOlder || !hasMoreRef.current) return;
    setLoadingOlder(true);
    try {
      hasMoreRef.current = await loadOlderMessages(conversationId);
    } catch {
      // keep hasMore as-is; user can scroll again to retry
    } finally {
      setLoadingOlder(false);
    }
  }, [conversationId, loadOlderMessages, loadingOlder]);

  const findQuotedIndex = useCallback((messageId: string) => {
    return rowsRef.current.findIndex(
      r =>
        r.type === 'message' &&
        (r.message.id === messageId || r.message.clientMsgId === messageId)
    );
  }, []);

  const flashQuoted = useCallback(
    (messageId: string) => {
      setHighlightId(messageId);
      highlightAnim.stopAnimation();
      highlightAnim.setValue(0);
      Animated.sequence([
        Animated.timing(highlightAnim, {
          toValue: 1,
          duration: 180,
          useNativeDriver: false,
        }),
        Animated.delay(900),
        Animated.timing(highlightAnim, {
          toValue: 0,
          duration: 500,
          useNativeDriver: false,
        }),
      ]).start(({ finished }) => {
        if (finished) setHighlightId(null);
      });
    },
    [highlightAnim]
  );

  const jumpToQuoted = useCallback(
    async (messageId?: string | null) => {
      if (!messageId || selectedIds.length > 0) return;
      let index = findQuotedIndex(messageId);
      let guard = 0;
      while (index < 0 && hasMoreRef.current && guard < 10) {
        guard += 1;
        try {
          const more = await loadOlderMessages(conversationId);
          if (!more) hasMoreRef.current = false;
        } catch {
          break;
        }
        await new Promise(resolve => setTimeout(resolve, 50));
        index = findQuotedIndex(messageId);
      }
      if (index < 0) return;
      const go = () => {
        try {
          listRef.current?.scrollToIndex({
            index,
            animated: true,
            viewPosition: 0.42,
          });
        } catch {
          // onScrollToIndexFailed retries
        }
      };
      requestAnimationFrame(go);
      setTimeout(go, 80);
      flashQuoted(messageId);
    },
    [conversationId, findQuotedIndex, flashQuoted, loadOlderMessages, selectedIds.length]
  );

  const startReply = (message: LocalMessage) => {
    if (message.deletedAt || selectionMode || !user) return;
    setEditingMessageId(null);
    setReplyTo(quoteFromMessage(message, user.id, user.username, otherUsername));
    setTimeout(() => inputRef.current?.focus(), 40);
  };

  const takeReply = () => {
    const q = replyTo;
    setReplyTo(null);
    return q;
  };

  const emitTyping = (text: string) => {
    setDraft(text);
    if (!text.trim()) {
      if (isTypingRef.current) {
        isTypingRef.current = false;
        sendTyping(conversationId, false);
      }
      return;
    }
    if (!isTypingRef.current) {
      isTypingRef.current = true;
      sendTyping(conversationId, true);
    }
    if (typingTimeoutRef.current) clearTimeout(typingTimeoutRef.current);
    typingTimeoutRef.current = setTimeout(() => {
      isTypingRef.current = false;
      sendTyping(conversationId, false);
    }, 2500);
  };

  const cancelEdit = () => {
    setEditingMessageId(null);
    setDraft('');
  };

  const submit = async () => {
    const content = draft.trim();
    if (!content) return;
    setDraft('');
    if (isTypingRef.current) {
      isTypingRef.current = false;
      sendTyping(conversationId, false);
    }
    setSendError(null);
    if (editingMessageId) {
      const id = editingMessageId;
      setEditingMessageId(null);
      try {
        await editMessage(conversationId, id, content);
      } catch {
        setSendError('Failed to edit message');
      }
      return;
    }
    try {
      await send(conversationId, content, { replyTo: takeReply() });
    } catch {
      setSendError('Message failed to send');
    }
  };

  const retryMessage = async (clientMsgId: string | null) => {
    if (!clientMsgId) return;
    if (canMessage !== true) {
      setSendError(composerNotice || "You can't message this person.");
      return;
    }
    setSendError(null);
    try {
      await retry(conversationId, clientMsgId);
    } catch (err) {
      setSendError(err instanceof Error ? err.message : 'Message failed to send');
    }
  };

  const pickPhotoOrVideo = async (mediaType: 'photo' | 'video') => {
    setAttachMenuOpen(false);
    setSendError(null);
    const result = await launchImageLibrary({
      mediaType,
      selectionLimit: 1,
      quality: 0.8,
    });
    if (result.didCancel || !result.assets?.length) return;
    const asset = result.assets[0];
    if (!asset.uri) return;

    const isVideo = mediaType === 'video';
    const ext = isVideo ? 'mp4' : 'jpg';
    try {
      await sendLocalMedia(
        conversationId,
        {
          type: isVideo ? 'video' : 'image',
          localUri: asset.uri,
          mediaName: asset.fileName || `${isVideo ? 'video' : 'photo'}_${Date.now()}.${ext}`,
          mediaMimeType: asset.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
        },
        { replyTo: takeReply() }
      );
    } catch {
      setSendError('Upload failed');
    }
  };

  const pickFile = async () => {
    setAttachMenuOpen(false);
    setSendError(null);
    try {
      const [doc] = await pick({ type: [types.allFiles] });
      if (!doc?.uri) return;
      const [local] = await keepLocalCopy({
        files: [{ uri: doc.uri, fileName: doc.name ?? `file_${Date.now()}` }],
        destination: 'cachesDirectory',
      });
      const uri =
        local && local.status === 'success' ? local.localUri : doc.uri;
      if (!uri) return;
      const mime = guessMime(doc.name, doc.type);
      await sendLocalMedia(
        conversationId,
        {
          type: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file',
          localUri: uri,
          mediaName: doc.name || `file_${Date.now()}`,
          mediaMimeType: mime,
        },
        { replyTo: takeReply() }
      );
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      setSendError('File pick failed');
    }
  };

  const pickDirect = async () => {
    setAttachMenuOpen(false);
    setSendError(null);
    if (canMessage === false) {
      setSendError(composerNotice || "You can't message this person.");
      return;
    }
    let inApp = reachable;
    try {
      const p = await api.getPresence(otherUsername);
      inApp = p.reachable === true || (!!p.online && p.reachable !== false);
    } catch {
      // fall back to last known reachable
    }
    if (!inApp) {
      setSendError('They need to be in the app to receive a direct file.');
      return;
    }
    const liveNow = await waitUntilSocketConnected(5000);
    if (!liveNow) {
      setSendError('You need a live connection to send directly.');
      return;
    }
    try {
      const [doc] = await pick({ type: [types.allFiles] });
      if (!doc?.uri) return;
      try {
        const p = await api.getPresence(otherUsername);
        inApp = p.reachable === true || (!!p.online && p.reachable !== false);
      } catch {
        // keep last check
      }
      if (!inApp || !isSocketConnected()) {
        setSendError('They went offline. Direct send needs both of you in the app.');
        return;
      }
      const [local] = await keepLocalCopy({
        files: [{ uri: doc.uri, fileName: doc.name ?? `file_${Date.now()}` }],
        destination: 'cachesDirectory',
      });
      if (!local || local.status !== 'success' || !local.localUri) {
        throw new Error('Could not copy that file. Try another one.');
      }
      const mime = guessMime(doc.name, doc.type);
      await sendDirectMedia(conversationId, {
        type: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file',
        localUri: local.localUri,
        mediaName: doc.name || `file_${Date.now()}`,
        mediaMimeType: mime,
        size: typeof doc.size === 'number' ? doc.size : 0,
      });
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      if (err instanceof Error && err.message === 'Cancelled') return;
      setSendError(err instanceof Error ? err.message : 'Direct send failed');
    }
  };

  const takePhoto = async () => {
    setAttachMenuOpen(false);
    setSendError(null);
    const granted = await ensureCameraPermission();
    if (!granted) {
      setSendError('Camera permission denied');
      return;
    }
    const result = await launchCamera({ mediaType: 'photo', quality: 0.8, saveToPhotos: true });
    if (result.didCancel || !result.assets?.length) return;
    const asset = result.assets[0];
    if (!asset.uri) return;
    try {
      await sendLocalMedia(
        conversationId,
        {
          type: 'image',
          localUri: asset.uri,
          mediaName: asset.fileName || `photo_${Date.now()}.jpg`,
          mediaMimeType: asset.type || 'image/jpeg',
        },
        { replyTo: takeReply() }
      );
    } catch {
      setSendError('Upload failed');
    }
  };

  const toggleSelect = (id: string) => {
    setSelectedIds(prev =>
      prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]
    );
  };

  const clearSelection = () => setSelectedIds([]);

  const onMessagePress = (message: LocalMessage) => {
    if (selectionMode) {
      if (message.pending || message.failed) return;
      toggleSelect(message.id);
      return;
    }
    if (message.failed) {
      const incomingP2p =
        !!p2pTransferIdFromUrl(message.mediaUrl) && String(message.senderId) !== String(user?.id);
      if (incomingP2p) return;
      if (canMessage !== true) {
        setSendError(composerNotice || "You can't message this person.");
        return;
      }
      retryMessage(message.clientMsgId);
    }
  };

  const onMessageLongPress = (message: LocalMessage) => {
    if (message.deletedAt) return;
    if (selectionMode) {
      toggleSelect(message.id);
      return;
    }
    setSelectedIds([message.id]);
  };

  const openMediaUrl = (message: LocalMessage) => {
    if (message.pending || message.uploading || isUnlockingMedia(message)) return;
    if (isVisualMedia(message)) {
      if (!mediaUri(message)) {
        setSendError('File is not on this phone yet');
        return;
      }
      setViewerMessage(message);
      return;
    }
    setOpeningFile(true);
    openDocument(message)
      .catch(() => setSendError('Could not open this file'))
      .finally(() => setOpeningFile(false));
  };

  const startEditFromSelection = () => {
    const msg = selectedMessages[0];
    if (!msg) return;
    setEditingMessageId(msg.id);
    setReplyTo(null);
    setDraft(msg.content || '');
    clearSelection();
  };

  const copySelected = () => {
    const text = joinCopiedMessages(selectedMessages);
    if (!text) {
      showToast('Nothing to copy');
      return;
    }
    Clipboard.setString(text);
    const count = selectedMessages.filter(m => !m.deletedAt && (m.content || m.mediaName)).length;
    clearSelection();
    showToast(count > 1 ? `Copied ${count} messages` : 'Copied');
  };

  const confirmDeleteSelection = () => {
    setDeleteSheetOpen(false);
    const ids = [...selectedIds];
    clearSelection();
    hideMessages(conversationId, ids).catch(() => setSendError('Failed to delete message'));
  };

  const confirmDeleteEveryoneSelection = () => {
    setDeleteSheetOpen(false);
    const ids = [...selectedIds];
    clearSelection();
    Promise.all(ids.map(id => deleteMessage(conversationId, id, 'everyone'))).catch(() =>
      setSendError('Failed to delete for everyone')
    );
  };

  const onClearChat = () => {
    setHeaderMenuOpen(false);
    setConfirmKind('clear');
  };

  const onBlockUser = () => {
    setHeaderMenuOpen(false);
    setConfirmKind('block');
  };

  const onUnblockUser = () => {
    setHeaderMenuOpen(false);
    setConfirmKind('unblock');
  };

  const onUnfriendUser = () => {
    setHeaderMenuOpen(false);
    setConfirmKind('unfriend');
  };

  const runConfirmKind = async () => {
    const kind = confirmKind;
    setConfirmKind(null);
    try {
      if (kind === 'clear') await clearConversation(conversationId);
      if (kind === 'block') {
        const status = await api.blockUser(otherUsername);
        const gate = user ? await writeGateFromDb(user.id, status) : status;
        applyGate(gate);
      }
      if (kind === 'unblock') {
        const status = await api.unblockUser(otherUsername);
        const gate = user ? await writeGateFromDb(user.id, status) : status;
        applyGate(gate);
      }
      if (kind === 'unfriend') {
        const status = await api.unfriend(otherUsername);
        const gate = user ? await writeGateFromDb(user.id, status) : status;
        applyGate(gate);
      }
    } catch {
      setSendError(
        kind === 'clear'
          ? 'Could not clear this chat'
          : kind === 'block'
            ? 'Could not block this person'
            : kind === 'unfriend'
              ? 'Could not unfriend this person'
              : 'Could not unblock this person'
      );
    }
  };

  const openSearch = () => {
    setHeaderMenuOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    const local = messagesFor(conversationId);
    searchPoolRef.current = local;
    setSearchOpen(true);
    if (!user) return;
    void loadConvMessages(user.id, conversationId)
      .then(cached => {
        const byId = new Map(searchPoolRef.current.map(m => [m.id, m]));
        for (const m of cached) {
          if (m?.id && !byId.has(m.id)) byId.set(m.id, m as LocalMessage);
        }
        searchPoolRef.current = [...byId.values()];
      })
      .catch(() => {});
  };

  const runSearch = (q: string) => {
    setSearchQuery(q);
    const needle = q.trim().toLowerCase();
    if (!needle) {
      setSearchResults([]);
      return;
    }
    const pool = searchPoolRef.current.length ? searchPoolRef.current : messagesFor(conversationId);
    const hits: LocalMessage[] = [];
    const seen = new Set<string>();
    for (let i = pool.length - 1; i >= 0; i -= 1) {
      const m = pool[i];
      if (!m?.id || m.deletedAt || seen.has(m.id)) continue;
      seen.add(m.id);
      const hay = `${m.content || ''} ${m.mediaName || ''} ${m.replyTo?.preview || ''}`.toLowerCase();
      if (!hay.includes(needle)) continue;
      hits.push(m);
      if (hits.length >= 50) break;
    }
    setSearchResults(hits);
  };

  const presenceLabel = peerTyping
    ? `${otherUsername} is typing…`
    : online
      ? 'Online'
      : formatLastSeen(lastSeenAt);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      {selectionMode ? (
        <View style={[styles.header, styles.headerSelecting]}>
          <Pressable onPress={clearSelection} hitSlop={12} style={styles.backButton}>
            <CloseIcon color={colors.textPrimary} size={18} />
          </Pressable>
          <Text style={styles.selectionCount}>{selectedIds.length} selected</Text>
          <View style={{ flex: 1 }} />
          <Pressable onPress={copySelected} hitSlop={12} style={styles.backButton}>
            <CopyIcon color={colors.textPrimary} size={20} />
          </Pressable>
          {canEditSingle ? (
            <Pressable onPress={startEditFromSelection} hitSlop={12} style={styles.backButton}>
              <Text style={styles.selectionActionText}>Edit</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => setDeleteSheetOpen(true)} hitSlop={12} style={styles.backButton}>
            <TrashIcon color={colors.danger} size={20} />
          </Pressable>
        </View>
      ) : (
        <View style={styles.header}>
          <Pressable onPress={onBack} hitSlop={12} style={styles.backButton}>
            <ChevronLeftIcon color={colors.textPrimary} size={22} />
          </Pressable>
          <View style={styles.avatarWrap}>
            <Avatar name={otherUsername} size={40} />
            {online ? <View style={styles.onlineDot} /> : null}
          </View>
          <View style={{ flex: 1 }}>
            <View style={styles.headerNameRow}>
              <Text style={styles.headerName} numberOfLines={1}>
                {otherUsername}
              </Text>
              <LockIcon color={colors.textMuted} size={12} />
            </View>
            <Text style={[styles.headerPresence, peerTyping && { color: colors.primary }]}>
              {presenceLabel}
            </Text>
          </View>
          <Pressable onPress={() => setHeaderMenuOpen(true)} hitSlop={12} style={styles.backButton}>
            <MoreIcon color={colors.textPrimary} size={20} />
          </Pressable>
        </View>
      )}

      <KeyboardAvoidingView
        style={{ flex: 1 }}
        behavior="padding"
        keyboardVerticalOffset={0}>
        <FlatList
          ref={listRef}
          style={styles.messages}
          data={rows}
          inverted
          extraData={`${highlightId || ''}-${replyTo?.messageId || ''}-${peerTyping ? '1' : '0'}-${selectedIds.join(',')}`}
          keyExtractor={row => (row.type === 'day' ? row.key : row.message.id)}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.4}
          keyboardShouldPersistTaps="handled"
          onScrollToIndexFailed={info => {
            setTimeout(() => {
              listRef.current?.scrollToIndex({
                index: info.index,
                animated: true,
                viewPosition: 0.42,
              });
            }, 250);
          }}
          contentContainerStyle={{ paddingVertical: spacing.md }}
          ListHeaderComponent={peerTyping && !selectionMode ? <TypingDots /> : null}
          ListFooterComponent={
            <View style={styles.e2eChip}>
              <LockIcon color={colors.e2eChipText} size={13} />
              <Text style={styles.e2eChipText}>
                Messages are end-to-end encrypted. Only you and {otherUsername} can read them.
              </Text>
            </View>
          }
          renderItem={({ item }) => {
            if (item.type === 'day') {
              return (
                <View style={styles.dayWrap}>
                  <Text style={styles.dayText}>{item.label}</Text>
                </View>
              );
            }
            const { message, isMine, isFirstOfGroup } = item;
            const isSelected = selectedIds.includes(message.id);
            const showTicks = !selectionMode && isMine;
            const isDeleted = !!message.deletedAt;
            const isMediaVisual =
              !isDeleted &&
              (message.type === 'image' ||
                message.type === 'video' ||
                (message.mediaMimeType || '').startsWith('image/') ||
                (message.mediaMimeType || '').startsWith('video/'));
            const isFile = !isDeleted && message.type === 'file' && !isMediaVisual;
            const timeLabel = message.failed
              ? 'Failed'
              : message.pending || message.uploading
              ? `${transferVerb(message, isMine)}…`
              : formatClock(message.createdAt);
            const highlighted =
              highlightId === message.id || highlightId === message.clientMsgId;
            const rowHighlight = highlighted
              ? {
                  backgroundColor: highlightAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: ['rgba(88,86,214,0)', 'rgba(88,86,214,0.28)'],
                  }),
                }
              : null;

            return (
              <SwipeToReply
                enabled={!selectionMode && !isDeleted && !message.failed && !message.pending}
                onReply={() => startReply(message)}>
                <Animated.View
                  style={[
                    styles.bubbleRow,
                    isFirstOfGroup && { marginTop: spacing.md },
                    isSelected && styles.bubbleRowSelected,
                    rowHighlight,
                  ]}>
                  <Pressable
                    onPress={() => onMessagePress(message)}
                    onLongPress={() => onMessageLongPress(message)}
                    delayLongPress={350}
                    style={styles.bubblePress}>
                    {selectionMode ? (
                      <View style={styles.selectCheck}>
                        <CheckCircle checked={isSelected} size={22} />
                      </View>
                    ) : null}
                    <View
                      style={[
                        styles.bubbleSlot,
                        isMine ? styles.bubbleSlotMine : styles.bubbleSlotTheirs,
                      ]}>
                      <View
                        style={[
                          styles.bubble,
                          isMine ? styles.bubbleMine : styles.bubbleTheirs,
                          isMediaVisual && styles.bubbleMedia,
                          message.pending && !isMediaVisual && { opacity: 0.6 },
                          message.failed && !isMediaVisual && styles.bubbleFailed,
                        ]}>
                        {!isDeleted && message.replyTo ? (
                          <QuoteBlock
                            replyTo={message.replyTo}
                            isMine={isMine}
                            myUsername={user?.username}
                            onPress={() => jumpToQuoted(message.replyTo?.messageId)}
                          />
                        ) : null}
                        {isDeleted ? (
                          <Text
                            style={[
                              isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs,
                              styles.deletedText,
                            ]}>
                            This message was deleted
                          </Text>
                        ) : null}
                        {!isDeleted && isMediaVisual ? (
                          <MediaThumb
                            message={message}
                            isMine={isMine}
                            canRetry={isMine && canMessage === true}
                            onRetry={() => retryMessage(message.clientMsgId)}
                            onCancel={() => cancelP2pTransfer()}
                            onLongPress={() => onMessageLongPress(message)}
                            onOpen={() =>
                              selectionMode ? toggleSelect(message.id) : openMediaUrl(message)
                            }
                          />
                        ) : null}
                        {!isDeleted && isFile ? (
                          <FileChip
                            message={message}
                            isMine={isMine}
                            allowRetry={canMessage === true}
                            onRetry={() => retryMessage(message.clientMsgId)}
                            onCancel={() => cancelP2pTransfer()}
                            onLongPress={() => onMessageLongPress(message)}
                            onOpen={() =>
                              selectionMode ? toggleSelect(message.id) : openMediaUrl(message)
                            }
                          />
                        ) : null}
                        {!isDeleted && message.content && message.type === 'text' ? (
                          <LinkedText
                            value={unwrapStoredText(message.content) || message.content}
                            style={isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs}
                            linkStyle={isMine ? styles.bubbleLinkMine : styles.bubbleLinkTheirs}
                            linksEnabled={!selectionMode}
                          />
                        ) : null}
                        {!isDeleted && message.content && message.type !== 'text' ? (
                          <LinkedText
                            value={unwrapStoredText(message.content) || message.content}
                            style={[
                              isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs,
                              { marginTop: 4 },
                            ]}
                            linkStyle={isMine ? styles.bubbleLinkMine : styles.bubbleLinkTheirs}
                            linksEnabled={!selectionMode}
                          />
                        ) : null}
                        <View style={styles.stampRow}>
                          <BubbleStamp
                            isMine={isMine}
                            timeLabel={timeLabel}
                            edited={!isDeleted && !!message.editedAt}
                            showTicks={showTicks}
                            status={message.status}
                            pending={message.pending}
                            failed={message.failed}
                          />
                        </View>
                      </View>
                    </View>
                  </Pressable>
                </Animated.View>
              </SwipeToReply>
            );
          }}
        />

        {sendError ? (
          <View style={styles.errorBanner}>
            <Text style={styles.errorText}>{sendError}</Text>
          </View>
        ) : null}

        {editingMessageId ? (
          <View style={styles.editingBanner}>
            <Text style={styles.editingBannerText}>Editing message</Text>
            <Pressable onPress={cancelEdit} hitSlop={8}>
              <Text style={styles.editingBannerCancel}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}

        {replyTo && !editingMessageId && canMessage ? (
          <View style={styles.replyBar}>
            <View style={styles.replyBarAccent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.replyBarName} numberOfLines={1}>
                {replyTo.senderUsername === user?.username ? 'You' : replyTo.senderUsername}
              </Text>
              <Text style={styles.replyBarPreview} numberOfLines={1}>
                {replyTo.preview}
              </Text>
            </View>
            <Pressable onPress={() => setReplyTo(null)} hitSlop={10} style={styles.replyBarClose}>
              <CloseIcon color={colors.textMuted} size={16} />
            </Pressable>
          </View>
        ) : null}

        {canMessage === false ? (
          <View style={styles.blockedBar}>
            <Text style={styles.blockedBarText}>
              {composerNotice || "You can't message this person."}
            </Text>
            {blockedByMe ? (
              <Pressable onPress={onUnblockUser} hitSlop={8}>
                <Text style={styles.blockedBarAction}>Unblock</Text>
              </Pressable>
            ) : null}
          </View>
        ) : canMessage === true ? (
          <View style={styles.composer}>
            <Pressable
              onPress={() => setAttachMenuOpen(true)}
              style={({ pressed }) => [
                styles.attachButton,
                pressed && { backgroundColor: colors.primarySoft },
              ]}>
              <PlusIcon color={colors.primary} size={22} />
            </Pressable>
            <TextInput
              ref={inputRef}
              style={styles.composerInput}
              value={draft}
              onChangeText={emitTyping}
              placeholder="Message..."
              placeholderTextColor={colors.textMuted}
              keyboardType="default"
              autoCorrect
              multiline
            />
            <Pressable
              onPress={submit}
              disabled={!draft.trim()}
              style={({ pressed }) => [
                styles.sendButton,
                !draft.trim() && { opacity: 0.4 },
                pressed && { backgroundColor: colors.primaryPressed },
              ]}>
              <SendIcon color="#fff" size={20} />
            </Pressable>
          </View>
        ) : null}
      </KeyboardAvoidingView>

      <Modal
        visible={attachMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setAttachMenuOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setAttachMenuOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <Text style={styles.sheetTitle}>Attach</Text>
            <Pressable
              onPress={takePhoto}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <CameraIcon color={colors.textSecondary} size={22} />
              <Text style={styles.sheetItemText}>Camera</Text>
            </Pressable>
            <Pressable
              onPress={() => pickPhotoOrVideo('photo')}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <PhotoIcon color={colors.textSecondary} size={22} />
              <Text style={styles.sheetItemText}>Photo</Text>
            </Pressable>
            <Pressable
              onPress={() => pickPhotoOrVideo('video')}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <VideoIcon color={colors.textSecondary} size={22} />
              <Text style={styles.sheetItemText}>Video</Text>
            </Pressable>
            <Pressable
              onPress={pickFile}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <FileIcon color={colors.textSecondary} size={22} />
              <Text style={styles.sheetItemText}>File</Text>
            </Pressable>
            <Pressable
              onPress={pickDirect}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <DirectIcon color={colors.primary} size={22} />
              <View style={{ flex: 1 }}>
                <Text style={styles.sheetItemText}>Send directly</Text>
                <Text style={styles.sheetItemHint}>
                  Phone-to-phone, no upload. You both need to stay online.
                </Text>
              </View>
            </Pressable>
            <Pressable
              onPress={() => setAttachMenuOpen(false)}
              style={({ pressed }) => [
                styles.sheetItem,
                styles.sheetCancel,
                pressed && styles.sheetItemPressed,
              ]}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal
        visible={headerMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setHeaderMenuOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setHeaderMenuOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <Pressable
              onPress={openSearch}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Search</Text>
            </Pressable>
            <Pressable
              onPress={onClearChat}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Clear chat</Text>
            </Pressable>
            <Pressable
              onPress={isBlocked ? onUnblockUser : onBlockUser}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={[styles.sheetItemText, { color: colors.danger }]}>
                {isBlocked ? `Unblock @${otherUsername}` : `Block @${otherUsername}`}
              </Text>
            </Pressable>
            {canMessage === true || blockedByMe || isBlocked ? (
              <Pressable
                onPress={onUnfriendUser}
                style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
                <Text style={[styles.sheetItemText, { color: colors.danger }]}>
                  Unfriend @{otherUsername}
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setHeaderMenuOpen(false)}
              style={({ pressed }) => [
                styles.sheetItem,
                styles.sheetCancel,
                pressed && styles.sheetItemPressed,
              ]}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <ConfirmDialog
        visible={deleteSheetOpen}
        title={
          selectedIds.length > 1 ? `Delete ${selectedIds.length} messages?` : 'Delete this message?'
        }
        body={
          canDeleteEveryoneAll
            ? 'Delete for me hides it on this phone. Delete for everyone removes it for both of you.'
            : 'This hides the message on this phone only.'
        }
        onClose={() => setDeleteSheetOpen(false)}
        layout="stack"
        confirm={{
          label: 'Delete for me',
          danger: true,
          onPress: confirmDeleteSelection,
        }}
        secondary={
          canDeleteEveryoneAll
            ? {
                label: 'Delete for everyone',
                danger: true,
                onPress: confirmDeleteEveryoneSelection,
              }
            : undefined
        }
      />
      <ConfirmDialog
        visible={confirmKind === 'clear'}
        title="Clear this chat?"
        body="Messages are removed for you only. They keep their copy."
        onClose={() => setConfirmKind(null)}
        confirm={{ label: 'Clear chat', danger: true, onPress: () => void runConfirmKind() }}
      />
      <ConfirmDialog
        visible={confirmKind === 'block'}
        title={`Block ${otherUsername}?`}
        body="They won't be able to message you. This does not unfriend them."
        onClose={() => setConfirmKind(null)}
        layout="stack"
        icon="block"
        confirm={{ label: 'Block', danger: true, onPress: () => void runConfirmKind() }}
      />
      <ConfirmDialog
        visible={confirmKind === 'unblock'}
        title={`Unblock ${otherUsername}?`}
        body="You can message each other again."
        onClose={() => setConfirmKind(null)}
        confirm={{ label: 'Unblock', onPress: () => void runConfirmKind() }}
      />
      <ConfirmDialog
        visible={confirmKind === 'unfriend'}
        title={`Unfriend ${otherUsername}?`}
        body="You will not be able to message each other until you are friends again. This does not block them."
        onClose={() => setConfirmKind(null)}
        confirm={{ label: 'Unfriend', danger: true, onPress: () => void runConfirmKind() }}
      />

      <Modal
        visible={searchOpen}
        transparent
        animationType="slide"
        onRequestClose={() => setSearchOpen(false)}>
        <View style={styles.searchBackdrop}>
          <SafeAreaView style={styles.searchPanel} edges={['top', 'bottom']}>
            <View style={styles.searchHeader}>
              <TextInput
                style={styles.searchInput}
                value={searchQuery}
                onChangeText={runSearch}
                placeholder="Search in conversation"
                placeholderTextColor={colors.textMuted}
                autoFocus
              />
              <Pressable onPress={() => setSearchOpen(false)} hitSlop={8}>
                <Text style={styles.searchCancel}>Close</Text>
              </Pressable>
            </View>
            <FlatList
              data={searchResults}
              keyExtractor={m => m.id}
              contentContainerStyle={{ padding: spacing.lg }}
              ListEmptyComponent={
                searchQuery.trim() ? (
                  <Text style={styles.searchEmpty}>No messages found</Text>
                ) : null
              }
              renderItem={({ item }) => (
                <Pressable
                  onPress={() => {
                    setSearchOpen(false);
                    void jumpToQuoted(item.id);
                  }}
                  style={styles.searchResultRow}>
                  <Text style={styles.searchResultMeta}>
                    {String(item.senderId) === String(user?.id) ? 'You' : otherUsername} ·{' '}
                    {formatClock(item.createdAt)}
                  </Text>
                  <Text style={styles.searchResultText} numberOfLines={2}>
                    {item.content || item.mediaName || 'Attachment'}
                  </Text>
                </Pressable>
              )}
            />
          </SafeAreaView>
        </View>
      </Modal>

      <MediaViewer message={viewerMessage} onClose={() => setViewerMessage(null)} />
      <OpeningOverlay visible={openingFile} />
    </SafeAreaView>
  );
}

function makeChatStyles(c: ColorTokens) {
  return {
  safe: {
    flex: 1,
    backgroundColor: c.chatWash,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 20,
    paddingVertical: spacing.sm,
    backgroundColor: c.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
    gap: spacing.sm,
  },
  headerSelecting: {
    backgroundColor: c.primarySoft,
    borderBottomColor: c.primarySoftBorder,
  },
  selectCheck: {
    marginRight: 8,
    alignSelf: 'center',
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectionCancel: {
    fontSize: 20,
    color: c.textPrimary,
  },
  selectionCount: {
    fontSize: 16,
    fontWeight: '700',
    color: c.textPrimary,
  },
  selectionActionText: {
    fontSize: 14,
    fontWeight: '700',
    color: c.primary,
  },
  avatarWrap: {
    position: 'relative',
  },
  onlineDot: {
    position: 'absolute',
    right: 0,
    bottom: 0,
    width: 11,
    height: 11,
    borderRadius: 6,
    backgroundColor: c.success,
    borderWidth: 2,
    borderColor: c.surface,
  },
  headerNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerName: {
    fontSize: 17,
    fontWeight: '700',
    color: c.textPrimary,
    letterSpacing: -0.3,
    maxWidth: '86%',
  },
  headerPresence: {
    fontSize: 12,
    color: c.textMuted,
    marginTop: 1,
  },
  messages: {
    flex: 1,
    paddingHorizontal: spacing.md,
    backgroundColor: c.chatWash,
  },
  e2eChip: {
    alignSelf: 'center',
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: c.e2eChip,
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginVertical: spacing.lg,
  },
  e2eChipText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    color: c.e2eChipText,
    fontWeight: '500',
  },
  dayWrap: {
    alignSelf: 'center',
    backgroundColor: c.dayChip,
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: 5,
    marginVertical: spacing.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  dayText: {
    fontSize: 12,
    fontWeight: '600',
    color: c.textSecondary,
    letterSpacing: 0.2,
  },
  bubbleRow: {
    marginTop: 3,
    flexDirection: 'row',
    alignItems: 'flex-end',
    borderRadius: radius.md,
    marginHorizontal: -spacing.md,
    paddingHorizontal: spacing.md,
    paddingVertical: 2,
  },
  bubbleSlot: {
    flex: 1,
  },
  bubbleSlotMine: {
    alignItems: 'flex-end',
  },
  bubbleSlotTheirs: {
    alignItems: 'flex-start',
  },
  bubbleRowSelected: {
    backgroundColor: 'rgba(88,86,214,0.14)',
  },
  bubblePress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  swipeReplyIcon: {
    position: 'absolute',
    left: 10,
    top: 0,
    bottom: 0,
    justifyContent: 'center',
    zIndex: 0,
  },
  quoteBox: {
    flexDirection: 'row',
    borderRadius: 10,
    paddingVertical: 6,
    paddingRight: 8,
    paddingLeft: 0,
    marginBottom: 8,
    overflow: 'hidden',
    minWidth: 140,
  },
  quoteMine: {
    backgroundColor: 'rgba(0,0,0,0.18)',
  },
  quoteTheirs: {
    backgroundColor: c.surfaceLow,
  },
  quoteBar: {
    width: 3,
    borderRadius: 2,
    marginRight: 8,
    marginLeft: 6,
  },
  quoteName: {
    fontSize: 12.5,
    fontWeight: '700',
  },
  quotePreview: {
    fontSize: 12.5,
    marginTop: 1,
    lineHeight: 16,
  },
  quotePreviewMine: {
    color: 'rgba(255,255,255,0.85)',
  },
  quotePreviewTheirs: {
    color: c.textSecondary,
  },
  bubble: {
    maxWidth: '80%',
    minWidth: 72,
    borderRadius: 18,
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 6,
    position: 'relative',
  },
  bubbleMedia: {
    paddingHorizontal: 4,
    paddingTop: 4,
    overflow: 'hidden',
  },
  bubbleMine: {
    backgroundColor: c.bubbleSent,
    borderBottomRightRadius: 4,
  },
  bubbleTheirs: {
    backgroundColor: c.bubbleReceived,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    borderBottomLeftRadius: 4,
  },
  typingRow: {
    alignItems: 'flex-start',
    marginTop: 2,
    marginBottom: 4,
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 58,
    paddingHorizontal: 14,
    paddingTop: 12,
    paddingBottom: 12,
    gap: 5,
  },
  typingDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
  },
  bubbleFailed: {
    backgroundColor: c.dangerSoft,
    borderWidth: 1,
    borderColor: c.danger,
  },
  bubbleTextMine: {
    color: '#fff',
    fontSize: 15,
    lineHeight: 21,
  },
  bubbleTextTheirs: {
    color: c.textPrimary,
    fontSize: 15,
    lineHeight: 21,
  },
  bubbleLinkMine: {
    color: '#B8E0FF',
    textDecorationLine: 'underline',
  },
  bubbleLinkTheirs: {
    color: c.primary,
    textDecorationLine: 'underline',
  },
  mediaWrap: {
    position: 'relative',
    width: 240,
    height: 240,
    borderRadius: radius.md,
    overflow: 'hidden',
    marginBottom: 4,
    backgroundColor: c.border,
  },
  mediaImage: {
    width: '100%',
    height: '100%',
  },
  mediaOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.45)',
    alignItems: 'center',
    justifyContent: 'flex-end',
    padding: 12,
    gap: 8,
  },
  progressPct: {
    color: '#fff',
    fontSize: 18,
    fontWeight: '800',
    marginBottom: 4,
  },
  progressTrack: {
    height: 4,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.25)',
    overflow: 'hidden',
    width: '100%',
    marginTop: 6,
  },
  progressFill: {
    height: 4,
    backgroundColor: '#fff',
  },
  playOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: 'rgba(0,0,0,0.55)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  playIcon: {
    color: '#fff',
    fontSize: 22,
    marginLeft: 3,
  },
  mediaDownloadWrap: {
    position: 'absolute',
    right: 8,
    bottom: 8,
  },
  chipDownload: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: c.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipDownloadLight: {
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  chipDownloadGlyph: {
    color: c.primary,
    fontSize: 18,
    fontWeight: '800',
    marginTop: -1,
  },
  retryOverlayText: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '700',
  },
  directCancelBtn: {
    marginTop: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
    borderRadius: 16,
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  directCancelText: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  fileCancelBtn: {
    alignSelf: 'flex-start',
    marginTop: 8,
    paddingVertical: 4,
    paddingHorizontal: 10,
  },
  fileCancelText: {
    fontSize: 13,
    fontWeight: '700',
    color: c.primary,
  },
  fileCancelTextMine: {
    fontSize: 13,
    fontWeight: '700',
    color: '#fff',
  },
  fileChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingVertical: 6,
    paddingHorizontal: 6,
    minWidth: 160,
    borderRadius: radius.md,
  },
  fileChipMine: {
    backgroundColor: 'rgba(255,255,255,0.12)',
  },
  fileChipTheirs: {
    backgroundColor: c.background,
  },
  fileIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: c.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fileIconWrapMine: {
    backgroundColor: 'rgba(255,255,255,0.2)',
  },
  fileIconText: {
    fontSize: 18,
  },
  fileRetry: {
    color: c.danger,
    fontSize: 12,
    fontWeight: '600',
    marginTop: 4,
  },
  directLabelMine: {
    marginTop: 4,
    fontSize: 11,
    color: 'rgba(255,255,255,0.75)',
  },
  directLabelTheirs: {
    marginTop: 4,
    fontSize: 11,
    color: c.textMuted,
  },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 4,
    marginHorizontal: 6,
  },
  metaRowMine: {
    justifyContent: 'flex-end',
    alignSelf: 'flex-end',
  },
  metaRowTheirs: {
    justifyContent: 'flex-start',
    alignSelf: 'flex-start',
  },
  bubbleStamp: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  stampRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    alignItems: 'center',
    marginTop: 2,
    marginLeft: 8,
  },
  bubbleMeta: {
    fontSize: 11,
    color: c.textMuted,
    fontWeight: '500',
  },
  bubbleMetaMine: {
    color: 'rgba(255,255,255,0.72)',
  },
  bubbleMetaTheirs: {
    color: c.textMuted,
  },
  metaMine: {
    color: c.textMuted,
  },
  metaTheirs: {
    color: c.textMuted,
  },
  deletedText: {
    fontStyle: 'italic',
    opacity: 0.75,
  },
  editedLabel: {
    fontSize: 11,
    fontStyle: 'italic',
    color: c.textMuted,
  },
  editedLabelMine: {
    color: 'rgba(255,255,255,0.72)',
  },
  ticks: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -1,
  },
  errorBanner: {
    backgroundColor: c.dangerSoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  errorText: {
    color: c.danger,
    fontSize: 12.5,
    fontWeight: '500',
  },
  editingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: c.primarySoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  editingBannerText: {
    color: c.primary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  editingBannerCancel: {
    color: c.primary,
    fontSize: 12.5,
    fontWeight: '700',
  },
  replyBar: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
    paddingHorizontal: 16,
    paddingVertical: 8,
    gap: 10,
  },
  replyBarAccent: {
    width: 3,
    alignSelf: 'stretch',
    borderRadius: 2,
    backgroundColor: c.primary,
  },
  replyBarName: {
    fontSize: 13,
    fontWeight: '700',
    color: c.primary,
  },
  replyBarPreview: {
    fontSize: 12.5,
    color: c.textSecondary,
    marginTop: 1,
  },
  replyBarClose: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  blockedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: c.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
  },
  blockedBarText: {
    color: c.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  blockedBarAction: {
    color: c.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: c.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
    gap: spacing.sm,
  },
  attachButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: c.surfaceLow,
  },
  composerInput: {
    flex: 1,
    minHeight: 52,
    maxHeight: 120,
    backgroundColor: c.surface,
    borderWidth: 1,
    borderColor: c.border,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: 14,
    paddingBottom: 14,
    fontSize: 15,
    color: c.textPrimary,
  },
  sendButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: c.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.borderStrong,
    marginBottom: spacing.md,
  },
  sheetTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: c.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: spacing.sm,
    paddingHorizontal: spacing.sm,
  },
  sheetItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingVertical: 16,
    paddingHorizontal: spacing.md,
    borderRadius: radius.md,
  },
  sheetItemPressed: {
    backgroundColor: c.background,
  },
  sheetItemText: {
    fontSize: 17,
    fontWeight: '600',
    color: c.textPrimary,
  },
  sheetItemHint: {
    marginTop: 4,
    fontSize: 12,
    color: c.textMuted,
  },
  sheetCancel: {
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
  },
  sheetCancelText: {
    fontSize: 17,
    fontWeight: '600',
    color: c.textSecondary,
    textAlign: 'center',
  },
  searchBackdrop: {
    flex: 1,
    backgroundColor: c.background,
  },
  searchPanel: {
    flex: 1,
  },
  searchHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: c.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  searchInput: {
    flex: 1,
    height: 52,
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: c.border,
    paddingHorizontal: spacing.lg,
    fontSize: 15,
    color: c.textPrimary,
  },
  searchCancel: {
    color: c.primary,
    fontSize: 15,
    fontWeight: '600',
  },
  searchEmpty: {
    textAlign: 'center',
    color: c.textMuted,
    marginTop: spacing.xl,
    fontSize: 14,
  },
  searchResultRow: {
    backgroundColor: c.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  searchResultMeta: {
    fontSize: 11.5,
    color: c.textMuted,
    fontWeight: '600',
    marginBottom: 4,
  },
  searchResultText: {
    fontSize: 14,
    color: c.textPrimary,
  },
  };
}

