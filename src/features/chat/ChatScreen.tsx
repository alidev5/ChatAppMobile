import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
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
import { p2pTransferIdFromUrl } from '../../core/p2p/types';
import { statusTicks, tickColor } from '../../core/chat/ticks';
import { api, ChatMessage } from '../../core/api/endpoints';
import {
  isSocketConnected,
  onTyping,
  sendTyping,
} from '../../core/socket';
import { useIsFocused } from '@react-navigation/native';
import { usePeerPresence } from '../../core/presence';
import { Avatar } from '../../components/ui';
import { ChevronLeftIcon, MoreIcon, PlusIcon, SendIcon } from '../../components/icons';
import { useToast } from '../../components/Toast';
import { saveMediaToPhone, isSavedToPhone } from '../../core/media/saveToDevice';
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
  if (message.localUri) return message.localUri;
  const url = message.mediaUrl;
  if (url && !url.startsWith('p2p:')) return url;
  return null;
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
  const pct = Math.max(0, Math.min(100, Math.round((ratio || 0) * 100)));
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
    const isMine = String(message.senderId) === String(myId);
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
  if (message.pending || message.uploading || message.failed) return null;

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
}: {
  message: LocalMessage;
  onRetry: () => void;
  onOpen: () => void;
}) {
  const uri = mediaUri(message);
  const isVideo = message.type === 'video' || (message.mediaMimeType || '').startsWith('video/');
  const showSpinner = !!(message.pending || message.uploading);
  const showRetry = !!message.failed;
  const ratio = message.uploadProgress;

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
          <Text style={styles.progressPct}>{Math.round((ratio || 0) * 100)}%</Text>
          <ProgressLine ratio={ratio} />
        </View>
      ) : null}
      {showRetry ? (
        <View style={styles.mediaOverlay}>
          <Text style={styles.retryOverlayText}>Tap to retry</Text>
        </View>
      ) : null}
      {!showSpinner && !showRetry && uri ? (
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
  return (
    <Pressable
      onPress={() => {
        if (message.failed) {
          onRetry();
          return;
        }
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
        {message.pending || message.uploading ? (
          <View style={{ marginTop: 8 }}>
            <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>
              {Math.round((message.uploadProgress || 0) * 100)}%
            </Text>
            <ProgressLine
              ratio={message.uploadProgress}
              color={isMine ? '#fff' : colors.primary}
              trackColor={isMine ? 'rgba(255,255,255,0.35)' : colors.primarySoft}
            />
          </View>
        ) : p2pTransferIdFromUrl(message.mediaUrl) ? (
          <Text style={isMine ? styles.directLabelMine : styles.directLabelTheirs}>Sent directly</Text>
        ) : null}
        {message.failed ? <Text style={styles.fileRetry}>Tap to retry</Text> : null}
      </View>
      <ChipDownloadButton message={message} light={isMine} />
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
  const [draft, setDraft] = useState('');
  const [sendError, setSendError] = useState<string | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [attachMenuOpen, setAttachMenuOpen] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  const [isBlocked, setIsBlocked] = useState(false);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [deleteSheetOpen, setDeleteSheetOpen] = useState(false);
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
    if (!chatFocused) {
      setActiveConversation(null);
      return;
    }
    setActiveConversation(conversationId);
    return () => setActiveConversation(null);
  }, [chatFocused, conversationId, setActiveConversation]);

  useEffect(() => {
    if (!chatFocused) return;
    loadMessages(conversationId).catch(() => {});
  }, [chatFocused, conversationId, loadMessages]);

  useEffect(() => {
    if (!chatFocused) return;
    acknowledgeMessages(conversationId, messages);
  }, [chatFocused, conversationId, messages, acknowledgeMessages]);

  // Auto-dismiss error toasts so they don't linger.
  useEffect(() => {
    if (!sendError) return undefined;
    const id = setTimeout(() => setSendError(null), 3000);
    return () => clearTimeout(id);
  }, [sendError]);

  // Block status — hides the composer while blocked in either direction.
  useEffect(() => {
    let cancelled = false;
    api
      .listBlocks()
      .then(blocks => {
        if (!cancelled) setIsBlocked(blocks.some(b => b.username === otherUsername));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [otherUsername]);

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
    if (!chatFocused) return;
    const interval = setInterval(() => {
      if (!isSocketConnected()) {
        loadMessages(conversationId).catch(() => {});
      }
    }, 4000);
    return () => clearInterval(interval);
  }, [chatFocused, conversationId, loadMessages]);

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
      await sendLocalMedia(conversationId, {
        type: 'file',
        localUri: uri,
        mediaName: doc.name || `file_${Date.now()}`,
        mediaMimeType: doc.type || 'application/octet-stream',
      });
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      setSendError('File pick failed');
    }
  };

  const pickDirect = async () => {
    setAttachMenuOpen(false);
    setSendError(null);
    if (!isSocketConnected()) {
      setSendError('Direct send needs a live connection. Stay in the app and try again.');
      return;
    }
    try {
      const [doc] = await pick({ type: [types.allFiles] });
      if (!doc?.uri) return;
      const [local] = await keepLocalCopy({
        files: [{ uri: doc.uri, fileName: doc.name ?? `file_${Date.now()}` }],
        destination: 'cachesDirectory',
      });
      const uri = local && local.status === 'success' ? local.localUri : doc.uri;
      if (!uri) return;
      await sendDirectMedia(conversationId, {
        type: 'file',
        localUri: uri,
        mediaName: doc.name || `file_${Date.now()}`,
        mediaMimeType: doc.type || 'application/octet-stream',
        size: typeof doc.size === 'number' ? doc.size : 0,
      });
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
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
    if (message.pending || message.uploading) return;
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
    Alert.alert('Clear chat?', 'This clears the chat for you only.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Clear',
        style: 'destructive',
        onPress: async () => {
          try {
            await clearConversation(conversationId);
          } catch {
            setSendError('Failed to clear chat');
          }
        },
      },
    ]);
  };

  const onBlockUser = () => {
    setHeaderMenuOpen(false);
    Alert.alert(`Block @${otherUsername}?`, 'They will be removed as a friend and won\u2019t be able to message you.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Block',
        style: 'destructive',
        onPress: async () => {
          try {
            await api.blockUser(otherUsername);
            setIsBlocked(true);
          } catch {
            setSendError('Failed to block user');
          }
        },
      },
    ]);
  };

  const onUnblockUser = () => {
    setHeaderMenuOpen(false);
    Alert.alert(`Unblock @${otherUsername}?`, 'You can message each other again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Unblock',
        onPress: async () => {
          try {
            await api.unblockUser(otherUsername);
            setIsBlocked(false);
          } catch {
            setSendError('Failed to unblock user');
          }
        },
      },
    ]);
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
        <View style={styles.header}>
          <Pressable onPress={clearSelection} hitSlop={12} style={styles.backButton}>
            <Text style={styles.selectionCancel}>✕</Text>
          </Pressable>
          <Text style={styles.selectionCount}>{selectedIds.length} selected</Text>
          <View style={{ flex: 1 }} />
          {canEditSingle ? (
            <Pressable onPress={startEditFromSelection} hitSlop={12} style={styles.backButton}>
              <Text style={styles.selectionActionText}>Edit</Text>
            </Pressable>
          ) : null}
          <Pressable onPress={() => setDeleteSheetOpen(true)} hitSlop={12} style={styles.backButton}>
            <Text style={[styles.selectionActionText, { color: colors.danger }]}>Delete</Text>
          </Pressable>
        </View>
      ) : (
        <View style={styles.header}>
          <Pressable onPress={onBack} hitSlop={12} style={styles.backButton}>
            <ChevronLeftIcon color={colors.textPrimary} size={22} />
          </Pressable>
          <View style={styles.avatarWrap}>
            <Avatar name={otherUsername} size={38} />
            {online ? <View style={styles.onlineDot} /> : null}
          </View>
          <View style={{ flex: 1 }}>
            <Text style={styles.headerName}>{otherUsername}</Text>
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
          contentContainerStyle={{ paddingVertical: spacing.lg }}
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
            const ticks = isMine ? statusTicks(message.status, message.pending, message.failed) : '';
            const ticksColor = tickColor(message.status, isMine, message.pending);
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
                  isMine ? styles.bubbleRowMine : styles.bubbleRowTheirs,
                  isFirstOfGroup && { marginTop: spacing.md },
                  isSelected && styles.bubbleRowSelected,
                ]}>
                <View
                  style={[
                    styles.bubble,
                    isMine ? styles.bubbleMine : styles.bubbleTheirs,
                    isMediaVisual && styles.bubbleMedia,
                    message.pending && !isMediaVisual && { opacity: 0.6 },
                    message.failed && !isMediaVisual && styles.bubbleFailed,
                  ]}>
                  {isSelected ? (
                    <View style={[styles.selectionBadge, isMine ? { right: -6 } : { left: -6 }]}>
                      <Text style={styles.selectionBadgeCheck}>✓</Text>
                    </View>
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
                  <View style={styles.metaRow}>
                    {!isDeleted && message.editedAt ? (
                      <Text style={[styles.editedLabel, isMine ? styles.metaMine : styles.metaTheirs]}>
                        edited
                      </Text>
                    ) : null}
                    <Text style={[styles.bubbleMeta, isMine ? styles.metaMine : styles.metaTheirs]}>
                      {message.failed
                        ? 'Failed'
                        : message.pending || message.uploading
                        ? 'Sending…'
                        : formatClock(message.createdAt)}
                    </Text>
                    {ticks ? (
                      <Text style={[styles.ticks, { color: ticksColor }]}>{ticks}</Text>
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

        {isBlocked ? (
          <View style={styles.blockedBar}>
            <Text style={styles.blockedBarText}>You blocked this contact.</Text>
            <Pressable onPress={onUnblockUser} hitSlop={8}>
              <Text style={styles.blockedBarAction}>Unblock to message</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.composer}>
            <Pressable
              onPress={() => setAttachMenuOpen(true)}
              style={({ pressed }) => [
                styles.attachButton,
                pressed && { backgroundColor: colors.primarySoft },
              ]}>
              <PlusIcon color={colors.primary} size={18} />
            </Pressable>
            <TextInput
              style={styles.composerInput}
              value={draft}
              onChangeText={emitTyping}
              placeholder="Message"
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
              <SendIcon color="#fff" size={18} />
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
            <Text style={styles.sheetTitle}>Attach</Text>
            <Pressable
              onPress={takePhoto}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Camera</Text>
            </Pressable>
            <Pressable
              onPress={() => pickPhotoOrVideo('photo')}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Photo</Text>
            </Pressable>
            <Pressable
              onPress={() => pickPhotoOrVideo('video')}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Video</Text>
            </Pressable>
            <Pressable
              onPress={pickFile}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>File</Text>
            </Pressable>
            <Pressable
              onPress={pickDirect}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Send directly</Text>
              <Text style={styles.sheetItemHint}>
                Phone-to-phone, no upload. You both need to stay online.
              </Text>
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

      <Modal
        visible={deleteSheetOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setDeleteSheetOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDeleteSheetOpen(false)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>
              Delete {selectedIds.length > 1 ? `${selectedIds.length} messages` : 'message'}
            </Text>
            <Pressable
              onPress={confirmDeleteSelection}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={[styles.sheetItemText, { color: colors.danger }]}>Delete for me</Text>
            </Pressable>
            {canDeleteEveryoneAll ? (
              <Pressable
                onPress={confirmDeleteEveryoneSelection}
                style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
                <Text style={[styles.sheetItemText, { color: colors.danger }]}>
                  Delete for everyone
                </Text>
              </Pressable>
            ) : null}
            <Pressable
              onPress={() => setDeleteSheetOpen(false)}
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
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    gap: spacing.md,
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
  headerName: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  headerPresence: {
    fontSize: 12,
    color: colors.textMuted,
    marginTop: 1,
  },
  messages: {
    flex: 1,
    paddingHorizontal: spacing.lg,
  },
  dayWrap: {
    alignSelf: 'center',
    backgroundColor: colors.surface,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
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
    borderRadius: radius.md,
  },
  bubbleRowMine: {
    justifyContent: 'flex-end',
  },
  bubbleRowTheirs: {
    justifyContent: 'flex-start',
  },
  bubbleRowSelected: {
    backgroundColor: colors.primarySoft,
  },
  bubble: {
    maxWidth: '78%',
    borderRadius: radius.lg,
    paddingHorizontal: spacing.md + 2,
    paddingVertical: spacing.sm + 2,
    position: 'relative',
  },
  bubbleMedia: {
    paddingHorizontal: 4,
    paddingTop: 4,
    overflow: 'hidden',
  },
  bubbleMine: {
    backgroundColor: colors.bubbleSent,
    borderBottomRightRadius: 6,
  },
  bubbleTheirs: {
    backgroundColor: colors.bubbleReceived,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    borderBottomLeftRadius: 6,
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
  selectionBadge: {
    position: 'absolute',
    top: -6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 2,
    borderColor: colors.surface,
    zIndex: 1,
  },
  selectionBadgeCheck: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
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
    justifyContent: 'flex-end',
    gap: 4,
    marginTop: 3,
  },
  bubbleMeta: {
    fontSize: 10.5,
  },
  metaMine: {
    color: 'rgba(255,255,255,0.75)',
  },
  metaTheirs: {
    color: colors.textMuted,
  },
  deletedText: {
    fontStyle: 'italic',
    opacity: 0.75,
  },
  editedLabel: {
    fontSize: 10.5,
    fontStyle: 'italic',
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
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  attachButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
  },
  composerInput: {
    flex: 1,
    minHeight: 42,
    maxHeight: 120,
    backgroundColor: colors.background,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    paddingHorizontal: spacing.lg,
    paddingTop: 11,
    paddingBottom: 11,
    fontSize: 15,
    color: colors.textPrimary,
  },
  sendButton: {
    width: 42,
    height: 42,
    borderRadius: 21,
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
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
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
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.sm,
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
    height: 42,
    backgroundColor: colors.background,
    borderRadius: radius.xl,
    borderWidth: StyleSheet.hairlineWidth,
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
