import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Platform, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { api } from '../../core/api/endpoints';
import { isSocketConnected, onPresence } from '../../core/socket';
import { ReceiptTicks } from '../../core/chat/ticks';
import { Avatar, EmptyState } from '../../components/ui';
import { CheckCircle } from '../../components/CheckCircle';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ChatIcon, CloseIcon, TrashIcon } from '../../components/icons';
import { colors, spacing, typography } from '../../theme';
import type { ConversationSummary } from '../../core/api/endpoints';

function formatTime(iso: string | null): string {
  if (!iso) return '';
  const date = new Date(iso);
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  if (sameDay) {
    return date.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
}

function previewText(item: ConversationSummary, myId: string | undefined): string {
  const lm = item.lastMessage;
  if (!lm) return 'Say hello!';
  let body = '';
  if (lm.type === 'image') body = lm.mediaName || 'Photo';
  else if (lm.type === 'video') body = lm.mediaName || 'Video';
  else if (lm.type === 'file') body = lm.mediaName || 'File';
  else body = lm.content || '';
  const mine = !!(myId && String(lm.senderId) === String(myId));
  return mine ? `You: ${body}` : body;
}

export function ConversationsScreen({
  onOpenConversation,
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
}) {
  const { conversations, refreshConversations, deleteConversations } = useChat();
  const { user } = useSession();
  const [refreshing, setRefreshing] = useState(false);
  const [onlineByUser, setOnlineByUser] = useState<Record<string, boolean>>({});
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const selecting = selectedIds.length > 0;

  useEffect(() => {
    refreshConversations().catch(() => {});
  }, [refreshConversations]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (!isSocketConnected()) {
        refreshConversations().catch(() => {});
      }
    }, 10000);
    return () => clearInterval(interval);
  }, [refreshConversations]);

  useEffect(() => {
    let cancelled = false;
    const names = conversations
      .map(c => c.otherUsername)
      .filter((n): n is string => !!n)
      .slice(0, 20);

    const pollPresence = async () => {
      if (names.length === 0) return;
      const entries = await Promise.all(
        names.map(async username => {
          try {
            const p = await api.getPresence(username);
            return [username, p.online] as const;
          } catch {
            return [username, false] as const;
          }
        })
      );
      if (!cancelled) setOnlineByUser(Object.fromEntries(entries));
    };

    pollPresence().catch(() => {});
    const interval = setInterval(() => {
      pollPresence().catch(() => {});
    }, 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [conversations]);

  useEffect(() => {
    return onPresence(
      data => {
        setOnlineByUser(prev => {
          const conv = conversations.find(c => String(c.otherUserId) === String(data.userId));
          if (!conv?.otherUsername) return prev;
          return { ...prev, [conv.otherUsername]: true };
        });
      },
      data => {
        setOnlineByUser(prev => {
          const conv = conversations.find(c => String(c.otherUserId) === String(data.userId));
          if (!conv?.otherUsername) return prev;
          return { ...prev, [conv.otherUsername]: false };
        });
      }
    );
  }, [conversations]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshConversations();
    } finally {
      setRefreshing(false);
    }
  }, [refreshConversations]);

  const toggleSelect = (id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  };

  const onDelete = async () => {
    setDeleting(true);
    try {
      await deleteConversations(selectedIds);
      setSelectedIds([]);
      setConfirmDelete(false);
    } finally {
      setDeleting(false);
    }
  };

  return (
    <View style={styles.wrap}>
      {selecting ? (
        <View style={styles.selectBar}>
          <Pressable onPress={() => setSelectedIds([])} hitSlop={10} style={styles.selectIconBtn}>
            <CloseIcon color={colors.textPrimary} size={18} />
          </Pressable>
          <Text style={styles.selectCount}>
            {selectedIds.length} selected
          </Text>
          <Pressable onPress={() => setConfirmDelete(true)} hitSlop={10} style={styles.selectIconBtn}>
            <TrashIcon color={colors.danger} size={20} />
          </Pressable>
        </View>
      ) : null}
      <FlatList
        style={styles.list}
        data={conversations}
        keyExtractor={item => item.id}
        contentContainerStyle={{ paddingBottom: spacing.xxl, flexGrow: 1 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        ListEmptyComponent={
          <EmptyState
            icon={<ChatIcon color={colors.primary} size={30} />}
            title="No chats yet"
            subtitle="Add a friend to start a conversation."
          />
        }
        renderItem={({ item }) => {
          const name = item.otherUsername || '?';
          const isOnline = !!(item.otherUsername && onlineByUser[item.otherUsername]);
          const unread = item.unreadCount || 0;
          const mine = !!(item.lastMessage && String(item.lastMessage.senderId) === String(user?.id));
          const showTicks = !selecting && mine;
          const selected = selectedIds.includes(item.id);
          return (
            <Pressable
              onPress={() => (selecting ? toggleSelect(item.id) : onOpenConversation(item))}
              onLongPress={() => toggleSelect(item.id)}
              delayLongPress={350}
              android_ripple={{ color: colors.primarySoftBorder }}
              style={({ pressed }) => [
                styles.row,
                selected && styles.rowSelected,
                Platform.OS === 'ios' && pressed && styles.rowPressed,
              ]}>
              {selecting ? (
                <View style={styles.checkWrap}>
                  <CheckCircle checked={selected} />
                </View>
              ) : null}
              <View style={styles.avatarWrap}>
                <Avatar name={name} size={48} />
                {isOnline ? <View style={styles.onlineDot} /> : null}
              </View>
              <View style={[styles.rowBody, styles.rowBodyBorder]}>
                <View style={styles.rowTop}>
                  <Text
                    style={[styles.rowName, unread > 0 && styles.rowNameUnread]}
                    numberOfLines={1}>
                    {item.otherUsername}
                  </Text>
                  <Text style={[styles.rowTime, unread > 0 && styles.rowTimeUnread]}>
                    {formatTime(item.lastMessage ? item.lastMessage.createdAt : item.lastMessageAt)}
                  </Text>
                </View>
                <View style={styles.rowBottom}>
                  {showTicks ? (
                    <ReceiptTicks status={item.lastMessage?.status} size={16} />
                  ) : null}
                  <Text
                    style={[styles.rowPreview, unread > 0 && styles.rowPreviewUnread]}
                    numberOfLines={1}>
                    {previewText(item, user?.id)}
                  </Text>
                  {unread > 0 && !selecting ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{unread > 99 ? '99+' : String(unread)}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        }}
      />
      <ConfirmDialog
        visible={confirmDelete}
        title={selectedIds.length > 1 ? `Delete ${selectedIds.length} chats?` : 'Delete this chat?'}
        body="This removes the chat from your list. They will not be notified. New messages will open it again."
        onClose={() => setConfirmDelete(false)}
        layout="stack"
        confirm={{
          label: 'Delete',
          danger: true,
          loading: deleting,
          onPress: () => {
            void onDelete();
          },
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    flex: 1,
    backgroundColor: colors.background,
  },
  selectBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: spacing.md,
    paddingVertical: 10,
    backgroundColor: colors.primarySoft,
    gap: spacing.sm,
  },
  selectIconBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  selectCount: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  list: {
    flex: 1,
    backgroundColor: colors.background,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 72,
    paddingHorizontal: 20,
    paddingVertical: 11,
    gap: spacing.md,
    backgroundColor: colors.surface,
  },
  rowSelected: {
    backgroundColor: colors.primarySoft,
  },
  rowPressed: {
    backgroundColor: colors.background,
  },
  checkWrap: {
    marginRight: 2,
  },
  avatarWrap: {
    position: 'relative',
  },
  onlineDot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 13,
    height: 13,
    borderRadius: 7,
    backgroundColor: colors.success,
    borderWidth: 2.5,
    borderColor: colors.surface,
  },
  rowBody: {
    flex: 1,
    paddingBottom: 2,
  },
  rowBodyBorder: {
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
    paddingBottom: 12,
  },
  rowTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 3,
  },
  rowName: {
    ...typography.subheading,
    flex: 1,
    marginRight: spacing.sm,
  },
  rowNameUnread: {
    fontWeight: '700',
  },
  rowTime: {
    ...typography.small,
  },
  rowTimeUnread: {
    color: colors.primary,
    fontWeight: '700',
  },
  rowBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  ticks: {
    fontSize: 13,
    fontWeight: '700',
    marginRight: 2,
  },
  rowPreview: {
    ...typography.caption,
    flex: 1,
  },
  rowPreviewUnread: {
    color: colors.textPrimary,
    fontWeight: '600',
  },
  badge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    backgroundColor: colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: {
    color: '#fff',
    fontSize: 11,
    fontWeight: '700',
  },
});
