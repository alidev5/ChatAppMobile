import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Platform, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { useChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { api } from '../../core/api/endpoints';
import { isSocketConnected, onPresence } from '../../core/socket';
import { listTickColor, statusTicks } from '../../core/chat/ticks';
import { Avatar, EmptyState } from '../../components/ui';
import { ChatIcon } from '../../components/icons';
import { colors, radius, spacing, typography } from '../../theme';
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
  const prefix = String(lm.senderId) === String(myId) ? '' : '';
  if (lm.type === 'image') return `${prefix}${lm.mediaName || 'Photo'}`;
  if (lm.type === 'video') return `${prefix}${lm.mediaName || 'Video'}`;
  if (lm.type === 'file') return `${prefix}${lm.mediaName || 'File'}`;
  return `${prefix}${lm.content || ''}`;
}

export function ConversationsScreen({
  onOpenConversation,
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
}) {
  const { conversations, refreshConversations } = useChat();
  const { user } = useSession();
  const [refreshing, setRefreshing] = useState(false);
  const [onlineByUser, setOnlineByUser] = useState<Record<string, boolean>>({});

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

  return (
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
          title="No conversations yet"
          subtitle="Accept a friend request or add a friend to start chatting."
        />
      }
      renderItem={({ item }) => {
        const name = item.otherUsername || '?';
        const isOnline = !!(item.otherUsername && onlineByUser[item.otherUsername]);
        const unread = item.unreadCount || 0;
        const mine = !!(item.lastMessage && String(item.lastMessage.senderId) === String(user?.id));
        const ticks = mine ? statusTicks(item.lastMessage?.status, false, false) : '';
        return (
          <Pressable
            onPress={() => onOpenConversation(item)}
            android_ripple={{ color: colors.primarySoftBorder }}
            style={({ pressed }) => [
              styles.row,
              Platform.OS === 'ios' && pressed && styles.rowPressed,
            ]}>
            <View style={styles.avatarWrap}>
              <Avatar name={name} size={50} />
              {isOnline ? <View style={styles.onlineDot} /> : null}
            </View>
            <View style={styles.rowBody}>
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
                {ticks ? (
                  <Text style={[styles.ticks, { color: listTickColor(item.lastMessage?.status) }]}>
                    {ticks}
                  </Text>
                ) : null}
                <Text
                  style={[styles.rowPreview, unread > 0 && styles.rowPreviewUnread]}
                  numberOfLines={1}>
                  {previewText(item, user?.id)}
                </Text>
                {unread > 0 ? (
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
  );
}

const styles = StyleSheet.create({
  list: {
    flex: 1,
    paddingHorizontal: spacing.lg,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    marginTop: spacing.sm,
    gap: spacing.md,
  },
  rowPressed: {
    backgroundColor: colors.primarySoft,
    borderColor: colors.primarySoftBorder,
  },
  avatarWrap: {
    position: 'relative',
  },
  onlineDot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: colors.success,
    borderWidth: 2,
    borderColor: colors.surface,
  },
  rowBody: {
    flex: 1,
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
    fontWeight: '800',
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
    fontWeight: '800',
  },
});
