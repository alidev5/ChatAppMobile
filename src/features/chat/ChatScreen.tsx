import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  KeyboardAvoidingView,
  Modal,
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
import { ReceiptTicks } from '../../core/chat/ticks';
import { api, ChatMessage } from '../../core/api/endpoints';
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
import { colors, radius, spacing } from '../../theme';
import { MediaViewer, OpeningOverlay, openDocument, isVisualMedia } from './MediaViewer';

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

function ChipDownloadButton({
  message,
  light,
}: {
  message: LocalMessage;
  light?: boolean;
}) {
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
  canRetry,
  isMine,
}: {
  message: LocalMessage;
  onRetry: () => void;
  onOpen: () => void;
  canRetry?: boolean;
  isMine?: boolean;
}) {
  const uri = mediaUri(message);
  const isVideo = message.type === 'video' || (message.mediaMimeType || '').startsWith('video/');
  const showSpinner = !!(message.pending || message.uploading || isUnlockingMedia(message));
  const showRetry = !!message.failed && canRetry !== false;
  const ratio = clampProgress(message.uploadProgress);
  const verb = transferVerb(message, isMine);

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
      style={styles.mediaWrap}>
      {uri ? <Image source={{ uri }} style={styles.mediaImage} resizeMode="cover" /> : <View style={styles.mediaImage} />}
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
}: {
  message: LocalMessage;
  isMine: boolean;
  onOpen: () => void;
  onRetry: () => void;
}) {
  const canRetry = isMine && !!message.failed;
  const unlocking = isUnlockingMedia(message);
  const verb = transferVerb(message, isMine);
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
        {message.pending || message.uploading || unlocking ? (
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
  onBack,
}: {
  conversationId: string;
  otherUsername: string;
  onBack: () => void;
}) {
  const { user } = useSession();
  const {
    conversations,
    messagesFor,
    loadMessages,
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
  const { online, lastSeenAt } = usePeerPresence(otherUserId, otherUsername);
  const chatFocused = useIsFocused();
  const [appActive, setAppActive] = useState(AppState.currentState === 'active');
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);
  const [blockedByMe, setBlockedByMe] = useState(false);
  const [canMessage, setCanMessage] = useState(true);
  const [composerNotice, setComposerNotice] = useState<string | null>(null);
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
  const hasMoreRef = useRef(true);
  const typingTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const peerTypingClearRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isTypingRef = useRef(false);

  const messages = messagesFor(conversationId);
  const rows = buildRows(messages, user?.id);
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
    loadMessages(conversationId).catch(() => {});
    return onSocketConnect(() => {
      loadMessages(conversationId).catch(() => {});
    });
  }, [chatOnScreen, conversationId, loadMessages]);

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

  const refreshMessaging = useCallback(async () => {
    try {
      const status = await api.getMessagingStatus(otherUsername);
      setCanMessage(status.canMessage);
      setBlockedByMe(status.blockedByMe);
      setIsBlocked(status.blockedByMe || status.blockedByThem);
      if (status.canMessage) {
        setComposerNotice(null);
      } else if (status.blockedByMe) {
        setComposerNotice('You blocked this person. Messaging is turned off.');
      } else if (status.blockedByThem) {
        setComposerNotice("You can't message this person.");
      } else {
        setComposerNotice("You're no longer connected, so you can't send messages.");
      }
    } catch {
      // keep last known state
    }
  }, [otherUsername]);

  useEffect(() => {
    void refreshMessaging();
    const id = setInterval(() => {
      void refreshMessaging();
    }, 8000);
    return () => clearInterval(id);
  }, [refreshMessaging]);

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
      await send(conversationId, content);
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
      await sendLocalMedia(conversationId, {
        type: isVideo ? 'video' : 'image',
        localUri: asset.uri,
        mediaName: asset.fileName || `${isVideo ? 'video' : 'photo'}_${Date.now()}.${ext}`,
        mediaMimeType: asset.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
      });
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
      await sendLocalMedia(conversationId, {
        type: mime.startsWith('image/') ? 'image' : mime.startsWith('video/') ? 'video' : 'file',
        localUri: uri,
        mediaName: doc.name || `file_${Date.now()}`,
        mediaMimeType: mime,
      });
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
      await sendLocalMedia(conversationId, {
        type: 'image',
        localUri: asset.uri,
        mediaName: asset.fileName || `photo_${Date.now()}.jpg`,
        mediaMimeType: asset.type || 'image/jpeg',
      });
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
      retryMessage(message.clientMsgId);
    }
  };

  const onMessageLongPress = (message: LocalMessage) => {
    if (message.pending || message.failed || message.deletedAt) return;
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
        await refreshMessaging();
      }
      if (kind === 'unblock') {
        await api.unblockUser(otherUsername);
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
          style={styles.messages}
          data={rows}
          inverted
          keyExtractor={row => (row.type === 'day' ? row.key : row.message.id)}
          onEndReached={onEndReached}
          onEndReachedThreshold={0.4}
          contentContainerStyle={{ paddingVertical: spacing.md }}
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

            return (
              <Pressable
                onPress={() => onMessagePress(message)}
                onLongPress={() => onMessageLongPress(message)}
                delayLongPress={350}
                style={[
                  styles.bubbleRow,
                  isFirstOfGroup && { marginTop: spacing.md },
                  isSelected && styles.bubbleRowSelected,
                ]}>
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
                      onRetry={() => retryMessage(message.clientMsgId)}
                      onOpen={() => (selectionMode ? toggleSelect(message.id) : openMediaUrl(message))}
                    />
                  ) : null}
                  {!isDeleted && isFile ? (
                    <FileChip
                      message={message}
                      isMine={isMine}
                      onRetry={() => retryMessage(message.clientMsgId)}
                      onOpen={() => (selectionMode ? toggleSelect(message.id) : openMediaUrl(message))}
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
                </View>
                <View style={[styles.metaRow, isMine ? styles.metaRowMine : styles.metaRowTheirs]}>
                    {!isDeleted && message.editedAt ? (
                      <Text style={styles.editedLabel}>edited</Text>
                    ) : null}
                    <Text style={styles.bubbleMeta}>
                      {message.failed
                        ? 'Failed'
                        : message.pending || message.uploading
                        ? `${transferVerb(message, isMine)}…`
                        : formatClock(message.createdAt)}
                    </Text>
                    {showTicks ? (
                      <ReceiptTicks
                        status={message.status}
                        pending={message.pending}
                        failed={message.failed}
                        size={16}
                      />
                    ) : null}
                  </View>
                </View>
              </Pressable>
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

        {!canMessage ? (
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
        ) : (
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
              style={styles.composerInput}
              value={draft}
              onChangeText={emitTyping}
              placeholder="Message..."
              placeholderTextColor={colors.textMuted}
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
        )}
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
        body="They will be removed as a friend and cannot message you."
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
  );
}

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.chatWash,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 20,
    paddingVertical: spacing.sm,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: spacing.sm,
  },
  headerSelecting: {
    backgroundColor: colors.primarySoft,
    borderBottomColor: colors.primarySoftBorder,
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
    color: colors.textPrimary,
  },
  selectionCount: {
    fontSize: 16,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  selectionActionText: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.primary,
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
    backgroundColor: colors.success,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  headerNameRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  headerName: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
    letterSpacing: -0.3,
    maxWidth: '86%',
  },
  headerPresence: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 1,
  },
  messages: {
    flex: 1,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.chatWash,
  },
  e2eChip: {
    alignSelf: 'center',
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: colors.e2eChip,
    borderRadius: radius.full,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginVertical: spacing.lg,
  },
  e2eChipText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
    color: colors.e2eChipText,
    fontWeight: '500',
  },
  dayWrap: {
    alignSelf: 'center',
    backgroundColor: 'rgba(255,255,255,0.72)',
    borderRadius: radius.full,
    paddingHorizontal: spacing.md,
    paddingVertical: 4,
    marginVertical: spacing.md,
  },
  dayText: {
    fontSize: 12,
    fontWeight: '600',
    color: colors.textSecondary,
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
  bubble: {
    maxWidth: '80%',
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 12,
    position: 'relative',
  },
  bubbleMedia: {
    paddingHorizontal: 4,
    paddingTop: 4,
    overflow: 'hidden',
  },
  bubbleMine: {
    backgroundColor: colors.bubbleSent,
    borderBottomRightRadius: 4,
  },
  bubbleTheirs: {
    backgroundColor: colors.bubbleReceived,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderBottomLeftRadius: 4,
  },
  bubbleFailed: {
    backgroundColor: colors.dangerSoft,
    borderWidth: 1,
    borderColor: colors.danger,
  },
  bubbleTextMine: {
    color: '#fff',
    fontSize: 15,
    lineHeight: 21,
  },
  bubbleTextTheirs: {
    color: colors.textPrimary,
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
    backgroundColor: colors.border,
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
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipDownloadLight: {
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  chipDownloadGlyph: {
    color: colors.primary,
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
    backgroundColor: colors.background,
  },
  fileIconWrap: {
    width: 36,
    height: 36,
    borderRadius: radius.sm,
    backgroundColor: colors.primarySoft,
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
    color: colors.danger,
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
    color: colors.textMuted,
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
  bubbleMeta: {
    fontSize: 11,
    color: colors.textMuted,
    fontWeight: '500',
  },
  metaMine: {
    color: colors.textMuted,
  },
  metaTheirs: {
    color: colors.textMuted,
  },
  deletedText: {
    fontStyle: 'italic',
    opacity: 0.75,
  },
  editedLabel: {
    fontSize: 11,
    fontStyle: 'italic',
    color: colors.textMuted,
  },
  ticks: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: -1,
  },
  errorBanner: {
    backgroundColor: colors.dangerSoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 12.5,
    fontWeight: '500',
  },
  editingBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: colors.primarySoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  editingBannerText: {
    color: colors.primary,
    fontSize: 12.5,
    fontWeight: '600',
  },
  editingBannerCancel: {
    color: colors.primary,
    fontSize: 12.5,
    fontWeight: '700',
  },
  blockedBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    backgroundColor: colors.background,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  blockedBarText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '500',
  },
  blockedBarAction: {
    color: colors.primary,
    fontSize: 13,
    fontWeight: '700',
  },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 20,
    paddingVertical: 12,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  attachButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.surfaceLow,
  },
  composerInput: {
    flex: 1,
    minHeight: 52,
    maxHeight: 120,
    backgroundColor: colors.surface,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: 14,
    paddingBottom: 14,
    fontSize: 15,
    color: colors.textPrimary,
  },
  sendButton: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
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
    backgroundColor: colors.borderStrong,
    marginBottom: spacing.md,
  },
  sheetTitle: {
    fontSize: 13,
    fontWeight: '600',
    color: colors.textMuted,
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
    backgroundColor: colors.background,
  },
  sheetItemText: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  sheetItemHint: {
    marginTop: 4,
    fontSize: 12,
    color: colors.textMuted,
  },
  sheetCancel: {
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  sheetCancelText: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.textSecondary,
    textAlign: 'center',
  },
  searchBackdrop: {
    flex: 1,
    backgroundColor: colors.background,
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
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  searchInput: {
    flex: 1,
    height: 52,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    fontSize: 15,
    color: colors.textPrimary,
  },
  searchCancel: {
    color: colors.primary,
    fontSize: 15,
    fontWeight: '600',
  },
  searchEmpty: {
    textAlign: 'center',
    color: colors.textMuted,
    marginTop: spacing.xl,
    fontSize: 14,
  },
  searchResultRow: {
    backgroundColor: colors.surface,
    borderRadius: radius.md,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  searchResultMeta: {
    fontSize: 11.5,
    color: colors.textMuted,
    fontWeight: '600',
    marginBottom: 4,
  },
  searchResultText: {
    fontSize: 14,
    color: colors.textPrimary,
  },
});
