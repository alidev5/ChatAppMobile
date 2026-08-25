import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Animated,
  AppState,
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
import { useChat, LocalMessage, setPriorityChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { p2pTransferIdFromUrl, isIncomingP2p, formatBytes } from '../../core/p2p/types';
import { useP2p } from '../../core/p2p/P2pContext';
import { ReceiptTicks } from '../../core/chat/ticks';
import { api, ChatMessage, ReplyTo } from '../../core/api/endpoints';
import { loadAccountCache } from '../../core/offline/localDb';
import {
  composerNoticeFor,
  getCachedMessaging,
  setCachedMessaging,
  type MessagingStatus,
} from '../../core/messaging';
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
  DirectIcon,
  FileIcon,
  LockIcon,
  MoreIcon,
  PhotoIcon,
  PlusIcon,
  ReplyIcon,
  SendIcon,
  TrashIcon,
  VideoIcon,
} from '../../components/icons';
import { setForegroundSurface } from '../../core/push/fcm';
import { useToast } from '../../components/Toast';
import {
  saveMediaToPhone,
  isSavedToPhone,
  guessMime,
  displayMediaUri,
  isUnlockingMedia,
} from '../../core/media/saveToDevice';
import { radius, spacing, type ColorTokens } from '../../theme';
import { useColors, useTheme, useThemedStyles } from '../../ThemeContext';
import { MediaViewer, OpeningOverlay, openDocument, isVisualMedia } from './MediaViewer';

const ChatStylesContext = React.createContext<any>(null);

function useChatStyles() {
  const styles = React.useContext(ChatStylesContext);
  if (!styles) throw new Error('Chat styles missing');
  return styles;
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

function p2pFailLabel(reason?: string | null): string {
  const r = String(reason || '');
  if (/declin/i.test(r)) return 'They declined';
  if (/they cancelled/i.test(r)) return 'They cancelled';
  if (/cancel/i.test(r)) return 'Cancelled';
  return 'Failed';
}

function P2pCancelButton({
  transferId,
  light,
}: {
  transferId: string;
  light?: boolean;
}) {
  const styles = useChatStyles();
  const { cancelTransfer } = useP2p();
  return (
    <Pressable
      onPress={() => cancelTransfer(transferId)}
      hitSlop={10}
      style={[styles.p2pCancelHit, !light && styles.p2pCancelHitPlain]}>
      <Text style={light ? styles.p2pCancelLight : styles.p2pCancelDark}>Cancel</Text>
    </Pressable>
  );
}

function transferVerb(message: LocalMessage, isMine?: boolean): 'Waiting' | 'Sending' | 'Receiving' | 'Unlocking' {
  if (isUnlockingMedia(message)) return 'Unlocking';
  if (p2pTransferIdFromUrl(message.mediaUrl) && message.pending && !message.uploading) return 'Waiting';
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

function messageReplyPreview(message: LocalMessage): string {
  if (message.deletedAt) return 'This message was deleted';
  if (message.type === 'image') return 'Photo';
  if (message.type === 'video') return 'Video';
  if (message.type === 'file') return message.mediaName || 'File';
  return String(message.content || '').replace(/\s+/g, ' ').trim().slice(0, 160) || 'Message';
}

function asReplyTo(
  message: LocalMessage,
  myUsername: string,
  otherUsername: string,
  myId: string
): ReplyTo {
  const mine = String(message.senderId) === String(myId);
  return {
    messageId: message.id,
    senderUsername: mine ? myUsername : otherUsername,
    type: message.type,
    preview: messageReplyPreview(message),
  };
}

function QuoteBlock({
  replyTo,
  isMine,
  myUsername,
  onPress,
}: {
  replyTo: ReplyTo;
  isMine: boolean;
  myUsername?: string;
  onPress?: () => void;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const quotingSelf = !!myUsername && replyTo.senderUsername === myUsername;
  const name = quotingSelf ? 'You' : replyTo.senderUsername;
  const barColor = quotingSelf ? (isMine ? 'rgba(255,255,255,0.9)' : colors.success) : isMine ? '#C4C2FF' : colors.primary;
  const nameColor = quotingSelf ? (isMine ? '#fff' : colors.success) : isMine ? '#E8E7FF' : colors.primary;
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

function TypingDots() {
  const styles = useChatStyles();
  const d1 = useRef(new Animated.Value(0)).current;
  const d2 = useRef(new Animated.Value(0)).current;
  const d3 = useRef(new Animated.Value(0)).current;
  const appear = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    Animated.spring(appear, { toValue: 1, useNativeDriver: true, friction: 7 }).start();
    const bounce = (v: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(v, { toValue: 1, duration: 220, useNativeDriver: true }),
          Animated.timing(v, { toValue: 0, duration: 220, useNativeDriver: true }),
          Animated.delay(160),
        ])
      );
    const a = bounce(d1, 0);
    const b = bounce(d2, 140);
    const c = bounce(d3, 280);
    a.start();
    b.start();
    c.start();
    return () => {
      a.stop();
      b.stop();
      c.stop();
    };
  }, [appear, d1, d2, d3]);
  const lift = (v: Animated.Value) => ({
    transform: [{ translateY: v.interpolate({ inputRange: [0, 1], outputRange: [0, -5] }) }],
  });
  return (
    <Animated.View
      style={[
        styles.typingRow,
        {
          opacity: appear,
          transform: [
            { translateY: appear.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
            { scale: appear.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) },
          ],
        },
      ]}>
      <View style={styles.typingBubble}>
        <Animated.View style={[styles.typingDot, lift(d1)]} />
        <Animated.View style={[styles.typingDot, lift(d2)]} />
        <Animated.View style={[styles.typingDot, lift(d3)]} />
      </View>
    </Animated.View>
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
          size={15}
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
  onSelect,
  selectionMode,
  canRetry,
  isMine,
}: {
  message: LocalMessage;
  onRetry: () => void;
  onOpen: () => void;
  onSelect?: () => void;
  selectionMode?: boolean;
  canRetry?: boolean;
  isMine?: boolean;
}) {
  const styles = useChatStyles();
  const { progress } = useP2p();
  const uri = mediaUri(message);
  const isVideo = message.type === 'video' || (message.mediaMimeType || '').startsWith('video/');
  const tid = p2pTransferIdFromUrl(message.mediaUrl);
  const live = tid && progress?.transferId === tid ? progress : null;
  const ratio = live && live.total > 0 ? live.sent / live.total : clampProgress(message.uploadProgress);
  const transferring = !!(message.uploading || live);
  const waiting = !!(message.pending && !transferring && !message.failed && tid);
  const showSpinner = !!(waiting || transferring || isUnlockingMedia(message));
  const showRetry = !!message.failed && canRetry !== false;
  const verb = transferring
    ? live?.direction === 'receive' || isIncomingP2p(message)
      ? 'Receiving'
      : 'Sending'
    : transferVerb(message, isMine);
  const failLabel = p2pFailLabel(message.failReason);
  const canCancel = !!(tid && (waiting || transferring) && !message.failed);

  return (
    <Pressable
      onPress={() => {
        if (selectionMode) {
          onSelect?.();
          return;
        }
        if (showRetry) {
          onRetry();
          return;
        }
        if (showSpinner) return;
        onOpen();
      }}
      onLongPress={() => onSelect?.()}
      delayLongPress={350}
      style={styles.mediaWrap}>
      {uri ? (
        <Image
          source={{ uri }}
          style={styles.mediaImage}
          resizeMode="cover"
          pointerEvents="none"
        />
      ) : (
        <View style={styles.mediaImage} pointerEvents="none" />
      )}
      {isVideo && !showSpinner && !showRetry ? (
        <View style={styles.playOverlay} pointerEvents="none">
          <View style={styles.playCircle}>
            <Text style={styles.playIcon}>▶</Text>
          </View>
        </View>
      ) : null}
      {showSpinner ? (
        <View style={styles.mediaOverlay} pointerEvents="box-none">
          {waiting ? (
            <Text style={styles.progressPct}>Waiting…</Text>
          ) : (
            <>
              <Text style={styles.progressPct}>
                {verb} · {progressPct(ratio)}%
                {live?.total ? ` · ${formatBytes(live.sent)}` : ''}
              </Text>
              <ProgressLine ratio={ratio} />
            </>
          )}
          {canCancel && tid ? <P2pCancelButton transferId={tid} light /> : null}
        </View>
      ) : null}
      {showRetry ? (
        <View style={styles.mediaOverlay} pointerEvents="none">
          <Text style={styles.retryOverlayText}>{failLabel}</Text>
          {canRetry !== false ? <Text style={styles.retryOverlayText}>Tap to retry</Text> : null}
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
  onSelect,
  selectionMode,
}: {
  message: LocalMessage;
  isMine: boolean;
  onOpen: () => void;
  onRetry: () => void;
  onSelect?: () => void;
  selectionMode?: boolean;
}) {
  const colors = useColors();
  const styles = useChatStyles();
  const { progress } = useP2p();
  const canRetry = isMine && !!message.failed;
  const unlocking = isUnlockingMedia(message);
  const tid = p2pTransferIdFromUrl(message.mediaUrl);
  const live = tid && progress?.transferId === tid ? progress : null;
  const transferring = !!(message.uploading || live);
  const waiting = !!(message.pending && !transferring && !message.failed && tid);
  const verb = transferring
    ? live?.direction === 'receive' || isIncomingP2p(message)
      ? 'Receiving'
      : 'Sending'
    : transferVerb(message, isMine);
  const ratio = live && live.total > 0 ? live.sent / live.total : message.uploadProgress;
  const failLabel = p2pFailLabel(message.failReason);
  const canCancel = !!(tid && (waiting || transferring) && !message.failed);
  return (
    <Pressable
      onPress={() => {
        if (selectionMode) {
          onSelect?.();
          return;
        }
        if (canRetry) {
          onRetry();
          return;
        }
        if (message.pending || message.uploading || unlocking) return;
        onOpen();
      }}
      onLongPress={() => onSelect?.()}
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
        {waiting ? (
          <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>Waiting…</Text>
        ) : transferring || unlocking ? (
          <View style={{ marginTop: 8 }}>
            <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>
              {verb}
              {transferring ? ` · ${progressPct(ratio)}%` : ''}
            </Text>
            <ProgressLine
              ratio={ratio}
              color={isMine ? '#fff' : colors.primary}
              trackColor={isMine ? 'rgba(255,255,255,0.35)' : colors.primarySoft}
            />
          </View>
        ) : p2pTransferIdFromUrl(message.mediaUrl) && !message.failed ? (
          <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>
            {isMine ? 'Sent directly' : 'Received directly'}
          </Text>
        ) : null}
        {canCancel && tid ? (
          <View style={{ marginTop: 8 }}>
            <P2pCancelButton transferId={tid} light={isMine} />
          </View>
        ) : null}
        {canRetry ? (
          <Text style={styles.fileRetry}>
            {failLabel} · Tap to retry
          </Text>
        ) : message.failed && tid ? (
          <Text style={styles.fileRetry}>{failLabel}</Text>
        ) : null}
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
  const {
    conversations,
    messagesFor,
    loadMessages,
    hydrateConversation,
    pullMessage,
    ingestPrefetchedMessages,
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
  const { online: liveOnline, lastSeenAt: liveLastSeen } = usePeerPresence(otherUserId, otherUsername);
  const colors = useColors();
  const { isDark } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const chatFocused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [isBlocked, setIsBlocked] = useState(() => {
    const cached = getCachedMessaging(otherUsername);
    return !!(cached && !cached.canMessage && (cached.blockedByMe || cached.blockedByThem));
  });
  const [blockedByMe, setBlockedByMe] = useState(
    () => !!getCachedMessaging(otherUsername)?.blockedByMe
  );
  const [canMessage, setCanMessage] = useState<boolean | null>(() => {
    const cached = getCachedMessaging(otherUsername);
    if (cached && !cached.canMessage) return false;
    return null;
  });
  const [composerNotice, setComposerNotice] = useState<string | null>(() => {
    const cached = getCachedMessaging(otherUsername);
    return cached && !cached.canMessage ? composerNoticeFor(cached) : null;
  });
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteSheetOpen, setDeleteSheetOpen] = useState(false);
  const [confirmKind, setConfirmKind] = useState<'clear' | 'block' | 'unblock' | null>(null);
  const [editingMessageId, setEditingMessageId] = useState<string | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<ChatMessage[]>([]);
  const [searching, setSearching] = useState(false);
  const [viewerMessage, setViewerMessage] = useState<LocalMessage | null>(null);
  const [openingFile, setOpeningFile] = useState(false);
  const [replyingTo, setReplyingTo] = useState<LocalMessage | null>(null);
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const hasMoreRef = useRef(true);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTypingClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);
  const inputRef = useRef<TextInput>(null);
  const listRef = useRef<FlatList<Row>>(null);
  const highlightAnim = useRef(new Animated.Value(0)).current;

  const messages = messagesFor(conversationId);
  const rows = buildRows(messages, user?.id);
  const rowsRef = useRef(rows);
  rowsRef.current = rows;
  const selectionMode = selectedIds.length > 0;
  const canSend = canMessage === true;
  const composerLocked = canMessage === false;
  const hidePeerPresence = isBlocked;
  const online = hidePeerPresence ? false : liveOnline;
  const lastSeenAt = hidePeerPresence ? null : liveLastSeen;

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
        !m.failed &&
        !p2pTransferIdFromUrl(m.mediaUrl) &&
        Date.now() - new Date(m.createdAt).getTime() <= DELETE_FOR_EVERYONE_WINDOW_MS
    );
  const canEditSingle =
    selectedMessages.length === 1 &&
    String(selectedMessages[0].senderId) === String(user?.id) &&
    selectedMessages[0].type === 'text' &&
    !selectedMessages[0].deletedAt;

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
    setPriorityChat(conversationId);
    let cancelled = false;
    void (async () => {
      await hydrateConversation(conversationId);
      if (cancelled) return;
      await ingestPrefetchedMessages();
      if (cancelled) return;
      if (focusMessageId) void pullMessage(focusMessageId);
      void loadMessages(conversationId).catch(() => {});
    })();
    const unsub = onSocketConnect(() => {
      if (focusMessageId) void pullMessage(focusMessageId);
      loadMessages(conversationId).catch(() => {});
    });
    return () => {
      cancelled = true;
      setPriorityChat(null);
      unsub();
    };
  }, [
    conversationId,
    focusMessageId,
    ingestPrefetchedMessages,
    hydrateConversation,
    pullMessage,
    loadMessages,
  ]);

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

  const messagingFromNetworkRef = useRef(false);

  const applyMessagingStatus = useCallback(
    (status: MessagingStatus) => {
      setCachedMessaging(otherUsername, status);
      setCanMessage(status.canMessage);
      setBlockedByMe(status.blockedByMe);
      setIsBlocked(status.blockedByMe || status.blockedByThem);
      setComposerNotice(composerNoticeFor(status));
    },
    [otherUsername]
  );

  const refreshMessaging = useCallback(async () => {
    try {
      const status = await api.getMessagingStatus(otherUsername);
      messagingFromNetworkRef.current = true;
      applyMessagingStatus(status);
    } catch {
      // keep last known state
    }
  }, [applyMessagingStatus, otherUsername]);

  useEffect(() => {
    messagingFromNetworkRef.current = false;
  }, [otherUsername]);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    loadAccountCache(user.id)
      .then(cached => {
        if (cancelled || messagingFromNetworkRef.current || !cached) return;
        const name = otherUsername.toLowerCase();
        const blocked = (cached.blocks || []).some(
          b => (b.username || '').toLowerCase() === name
        );
        const friend = (cached.friends || []).some(
          f => (f.username || '').toLowerCase() === name
        );
        if (blocked) {
          applyMessagingStatus({
            canMessage: false,
            friends: friend,
            blockedByMe: true,
            blockedByThem: false,
          });
        } else if (friend) {
          applyMessagingStatus({
            canMessage: true,
            friends: true,
            blockedByMe: false,
            blockedByThem: false,
          });
        } else if ((cached.friends || []).length > 0) {
          applyMessagingStatus({
            canMessage: false,
            friends: false,
            blockedByMe: false,
            blockedByThem: false,
          });
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [applyMessagingStatus, otherUsername, user]);

  useEffect(() => {
    void refreshMessaging();
    const id = setInterval(() => {
      void refreshMessaging();
    }, 30000);
    return () => clearInterval(id);
  }, [refreshMessaging]);

  // Typing indicator from peer.
  useEffect(() => {
    return onTyping(
      data => {
        if (data.conversationId !== conversationId) return;
        if (isBlocked) return;
        setPeerTyping(true);
        if (peerTypingClearRef.current) clearTimeout(peerTypingClearRef.current);
        peerTypingClearRef.current = setTimeout(() => setPeerTyping(false), 4000);
      },
      data => {
        if (data.conversationId !== conversationId) return;
        setPeerTyping(false);
      }
    );
  }, [conversationId, isBlocked]);

  useEffect(() => {
    if (!isBlocked) return;
    setPeerTyping(false);
    if (isTypingRef.current) {
      isTypingRef.current = false;
      sendTyping(conversationId, false);
    }
  }, [isBlocked, conversationId]);

  // When the realtime socket isn't available, poll for new messages while this chat is open.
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
        Animated.delay(1000),
        Animated.timing(highlightAnim, {
          toValue: 0,
          duration: 850,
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

  const emitTyping = (text: string) => {
    setDraft(text);
    if (!canSend) {
      if (isTypingRef.current) {
        isTypingRef.current = false;
        sendTyping(conversationId, false);
      }
      return;
    }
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

  const startReply = (message: LocalMessage) => {
    if (message.deletedAt || selectionMode) return;
    setEditingMessageId(null);
    setReplyingTo(message);
    setTimeout(() => inputRef.current?.focus(), 40);
  };

  const consumeReply = (): ReplyTo | null => {
    const target = replyingTo;
    setReplyingTo(null);
    if (!target || !user) return null;
    return asReplyTo(target, user.username, otherUsername, user.id);
  };

  const submit = async () => {
    const content = draft.trim();
    if (!content || canMessage !== true) return;
    setDraft('');
    if (isTypingRef.current) {
      isTypingRef.current = false;
      sendTyping(conversationId, false);
    }
    setSendError(null);
    if (editingMessageId) {
      const id = editingMessageId;
      setEditingMessageId(null);
      setReplyingTo(null);
      try {
        await editMessage(conversationId, id, content);
      } catch {
        setSendError('Failed to edit message');
      }
      return;
    }
    const replyTo = consumeReply();
    try {
      await send(conversationId, content, replyTo ? { replyTo } : undefined);
    } catch {
      setSendError('Message failed to send');
    }
  };

  const retryMessage = async (clientMsgId: string | null) => {
    if (!clientMsgId) return;
    setSendError(null);
    try {
      await retry(conversationId, clientMsgId);
    } catch {
      setSendError('Message failed to send');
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
        { replyTo: consumeReply() }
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
        { replyTo: consumeReply() }
      );
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      setSendError('File pick failed');
    }
  };

  const pickDirect = async () => {
    setAttachMenuOpen(false);
    setSendError(null);
    if (!online) {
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
      if (!online || !isSocketConnected()) {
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
      await sendDirectMedia(
        conversationId,
        {
          type: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file',
          localUri: local.localUri,
          mediaName: doc.name || `file_${Date.now()}`,
          mediaMimeType: mime,
          size: typeof doc.size === 'number' ? doc.size : 0,
        },
        { replyTo: consumeReply() }
      );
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
        { replyTo: consumeReply() }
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
      if (message.pending && !message.failed) return;
      toggleSelect(message.id);
      return;
    }
    if (message.failed) {
      const incomingP2p =
        !!p2pTransferIdFromUrl(message.mediaUrl) && String(message.senderId) !== String(user?.id);
      if (incomingP2p) return;
      retryMessage(message.clientMsgId);
    }
  };

  const onMessageLongPress = (message: LocalMessage) => {
    if ((message.pending && !message.failed) || message.deletedAt) return;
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
    setReplyingTo(null);
    setDraft(msg.content || '');
    clearSelection();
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

  const runConfirmKind = async () => {
    const kind = confirmKind;
    setConfirmKind(null);
    try {
      if (kind === 'clear') await clearConversation(conversationId);
      if (kind === 'block') {
        await api.blockUser(otherUsername);
        applyMessagingStatus({
          canMessage: false,
          friends: true,
          blockedByMe: true,
          blockedByThem: false,
        });
        await refreshMessaging();
      }
      if (kind === 'unblock') {
        await api.unblockUser(otherUsername);
        applyMessagingStatus({
          canMessage: true,
          friends: true,
          blockedByMe: false,
          blockedByThem: false,
        });
        await refreshMessaging();
      }
    } catch {
      setSendError(
        kind === 'clear'
          ? 'Could not clear this chat'
          : kind === 'block'
            ? 'Could not block this person'
            : 'Could not unblock this person'
      );
    }
  };

  const openSearch = () => {
    setHeaderMenuOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    setSearchOpen(true);
  };

  const runSearch = async (q: string) => {
    setSearchQuery(q);
    const query = q.trim();
    if (!query) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const results = await api.searchMessages(conversationId, query);
      setSearchResults(results);
    } catch {
      setSearchResults([]);
    } finally {
      setSearching(false);
    }
  };

  const presenceLabel = hidePeerPresence
    ? ''
    : peerTyping
    ? `${otherUsername} is typing…`
    : online
    ? 'Online'
    : lastSeenAt
    ? formatLastSeen(lastSeenAt)
    : '';

  return (
    <ChatStylesContext.Provider value={styles}>
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      {selectionMode ? (
        <View style={[styles.header, styles.headerSelecting]}>
          <Pressable onPress={clearSelection} hitSlop={12} style={styles.backButton}>
            <CloseIcon color={colors.textPrimary} size={18} />
          </Pressable>
          <Text style={styles.selectionCount}>{selectedIds.length} selected</Text>
          <View style={{ flex: 1 }} />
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
            {presenceLabel ? (
              <Text style={[styles.headerPresence, peerTyping && { color: colors.primary }]}>
                {presenceLabel}
              </Text>
            ) : null}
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
          extraData={`${peerTyping}-${replyingTo?.id || ''}-${highlightId || ''}`}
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
          ListHeaderComponent={peerTyping ? <TypingDots /> : null}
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
            const stamp = (
              <BubbleStamp
                isMine={isMine}
                timeLabel={timeLabel}
                edited={!isDeleted && !!message.editedAt}
                showTicks={showTicks}
                status={message.status}
                pending={message.pending}
                failed={message.failed}
              />
            );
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
                <View style={[styles.bubbleSlot, isMine ? styles.bubbleSlotMine : styles.bubbleSlotTheirs]}>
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
                      canRetry={isMine}
                      selectionMode={selectionMode}
                      onSelect={() => toggleSelect(message.id)}
                      onRetry={() => retryMessage(message.clientMsgId)}
                      onOpen={() => openMediaUrl(message)}
                    />
                  ) : null}
                  {!isDeleted && isFile ? (
                    <FileChip
                      message={message}
                      isMine={isMine}
                      selectionMode={selectionMode}
                      onSelect={() => toggleSelect(message.id)}
                      onRetry={() => retryMessage(message.clientMsgId)}
                      onOpen={() => openMediaUrl(message)}
                    />
                  ) : null}
                  {!isDeleted && message.content && message.type === 'text' ? (
                    <Text style={isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs}>
                      {message.content}
                    </Text>
                  ) : null}
                  {!isDeleted && message.content && message.type !== 'text' ? (
                    <Text
                      style={[
                        isMine ? styles.bubbleTextMine : styles.bubbleTextTheirs,
                        { marginTop: 4 },
                      ]}>
                      {message.content}
                    </Text>
                  ) : null}
                  <View style={styles.stampRow}>{stamp}</View>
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

        {replyingTo && !editingMessageId && canSend ? (
          <View style={styles.replyBar}>
            <View style={styles.replyBarAccent} />
            <View style={{ flex: 1 }}>
              <Text style={styles.replyBarName} numberOfLines={1}>
                {String(replyingTo.senderId) === String(user?.id) ? 'You' : otherUsername}
              </Text>
              <Text style={styles.replyBarPreview} numberOfLines={1}>
                {messageReplyPreview(replyingTo)}
              </Text>
            </View>
            <Pressable onPress={() => setReplyingTo(null)} hitSlop={10} style={styles.replyBarClose}>
              <CloseIcon color={colors.textMuted} size={16} />
            </Pressable>
          </View>
        ) : null}

        <View style={styles.composer}>
          <Pressable
            onPress={() => {
              if (!canSend) return;
              setAttachMenuOpen(true);
            }}
            style={({ pressed }) => [
              styles.attachButton,
              !canSend && { opacity: 0.35 },
              pressed && canSend && { backgroundColor: colors.primarySoft },
            ]}>
            <PlusIcon color={colors.primary} size={22} />
          </Pressable>
          {composerLocked ? (
            <View style={[styles.composerInput, styles.composerLockedField]}>
              <Text style={styles.composerLockedText} numberOfLines={2}>
                {composerNotice || "You can't message this person."}
              </Text>
              {blockedByMe ? (
                <Pressable onPress={onUnblockUser} hitSlop={8}>
                  <Text style={styles.blockedBarAction}>Unblock</Text>
                </Pressable>
              ) : null}
            </View>
          ) : (
            <TextInput
              ref={inputRef}
              style={styles.composerInput}
              value={draft}
              onChangeText={emitTyping}
              placeholder="Message..."
              placeholderTextColor={colors.textMuted}
              keyboardAppearance={isDark ? 'dark' : 'default'}
              editable={!composerLocked}
              multiline
            />
          )}
          <Pressable
            onPress={submit}
            disabled={!canSend || !draft.trim()}
            style={({ pressed }) => [
              styles.sendButton,
              (!canSend || !draft.trim()) && { opacity: 0.4 },
              pressed && canSend && { backgroundColor: colors.primaryPressed },
            ]}>
            <SendIcon color="#fff" size={20} />
          </Pressable>
        </View>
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
        body="They won't be able to message you. You'll stay friends, so unblocking lets you chat again."
        onClose={() => setConfirmKind(null)}
        layout="stack"
        icon="block"
        confirm={{ label: 'Block', danger: true, onPress: () => void runConfirmKind() }}
      />
      <ConfirmDialog
        visible={confirmKind === 'unblock'}
        title={`Unblock ${otherUsername}?`}
        body="If you're still friends, you can message each other again."
        onClose={() => setConfirmKind(null)}
        confirm={{ label: 'Unblock', onPress: () => void runConfirmKind() }}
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
            {searching ? (
              <ActivityIndicator style={{ marginTop: spacing.xl }} color={colors.primary} />
            ) : (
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
                  <View style={styles.searchResultRow}>
                    <Text style={styles.searchResultMeta}>
                      {String(item.senderId) === String(user?.id) ? 'You' : otherUsername} ·{' '}
                      {formatClock(item.createdAt)}
                    </Text>
                    <Text style={styles.searchResultText} numberOfLines={2}>
                      {item.content || item.mediaName || 'Attachment'}
                    </Text>
                  </View>
                )}
              />
            )}
          </SafeAreaView>
        </View>
      </Modal>

      <MediaViewer message={viewerMessage} onClose={() => setViewerMessage(null)} />
      <OpeningOverlay visible={openingFile} />
    </SafeAreaView>
    </ChatStylesContext.Provider>
  );
}

function makeStyles(c: ColorTokens) {
  return StyleSheet.create({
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
    paddingVertical: 4,
    marginVertical: spacing.md,
  },
  dayText: {
    fontSize: 12,
    fontWeight: '600',
    color: c.textSecondary,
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
  bubblePress: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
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
  typingRow: {
    alignItems: 'flex-start',
    paddingHorizontal: spacing.md,
    paddingTop: 6,
    paddingBottom: 2,
  },
  typingBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: c.bubbleReceived,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    borderRadius: 18,
    borderBottomLeftRadius: 4,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minWidth: 58,
  },
  typingDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: c.textMuted,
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
  bubble: {
    maxWidth: '80%',
    minWidth: 72,
    borderRadius: 18,
    paddingHorizontal: 10,
    paddingTop: 6,
    paddingBottom: 5,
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
  p2pCancelHit: {
    alignSelf: 'center',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 14,
    backgroundColor: 'rgba(255,255,255,0.18)',
  },
  p2pCancelHitPlain: {
    alignSelf: 'flex-start',
    backgroundColor: 'transparent',
    paddingHorizontal: 0,
    paddingVertical: 4,
  },
  p2pCancelLight: {
    color: '#fff',
    fontSize: 13,
    fontWeight: '700',
  },
  p2pCancelDark: {
    color: c.danger,
    fontSize: 13,
    fontWeight: '700',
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
  blockedBarAction: {
    color: c.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  composerLockedField: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  composerLockedText: {
    flex: 1,
    color: c.textSecondary,
    fontSize: 13,
    fontWeight: '500',
    lineHeight: 18,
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
    backgroundColor: c.composer,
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
  });
}
