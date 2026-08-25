import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { api, FriendRequestsResponse } from '../../core/api/endpoints';
import type { ConversationSummary } from '../../core/api/endpoints';
import { useChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { loadAccountCache, saveAccountCache } from '../../core/offline/localDb';
import { setCachedMessaging } from '../../core/messaging';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ChevronRightIcon, PeopleIcon } from '../../components/icons';
import { useToast } from '../../components/Toast';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

type PendingConfirm =
  | { type: 'unfriend'; username: string }
  | { type: 'cancel'; id: string; username: string }
  | { type: 'decline'; id: string; username: string }
  | null;

export function FriendsScreen({
  onOpenConversation,
  onIncomingCountChange,
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
  onIncomingCountChange?: (count: number) => void;
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { refreshConversations, openConversationWith } = useChat();
  const { user } = useSession();
  const { showToast } = useToast();
  const [requests, setRequests] = useState<FriendRequestsResponse>({ incoming: [], outgoing: [] });
  const [friends, setFriends] = useState<{ username: string }[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [actioning, setActioning] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm>(null);

  const load = useCallback(async () => {
    try {
      const [reqs, frs] = await Promise.all([api.getFriendRequests(), api.getFriends()]);
      setRequests(reqs);
      setFriends(frs);
      onIncomingCountChange?.(reqs.incoming.length);
      if (user) {
        const prev = await loadAccountCache(user.id);
        await saveAccountCache(user.id, {
          friends: frs,
          requests: reqs,
          blocks: prev?.blocks || [],
        });
      }
    } catch {
      if (!user) return;
      const cached = await loadAccountCache(user.id);
      if (cached) {
        setFriends(prev => (prev.length ? prev : cached.friends));
        setRequests(prev =>
          prev.incoming.length || prev.outgoing.length ? prev : cached.requests
        );
        onIncomingCountChange?.(cached.requests.incoming.length);
      }
    }
  }, [user, onIncomingCountChange]);

  useEffect(() => {
    if (!user) return;
    loadAccountCache(user.id)
      .then(cached => {
        if (!cached) return;
        setFriends(prev => (prev.length ? prev : cached.friends));
        setRequests(prev =>
          prev.incoming.length || prev.outgoing.length ? prev : cached.requests
        );
      })
      .catch(() => {});
    load().catch(() => {});
  }, [load, user]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const accept = async (id: string) => {
    setActioning(id);
    try {
      await api.acceptFriendRequest(id);
      await Promise.all([load(), refreshConversations()]);
    } finally {
      setActioning(null);
    }
  };

  const openFriendChat = async (username: string) => {
    setActioning(`chat:${username}`);
    try {
      const conversation = await openConversationWith(username);
      onOpenConversation(conversation);
    } catch (err) {
      showToast(
        'Could not open chat',
        err instanceof Error ? err.message : 'Try again in a moment.',
        'danger'
      );
    } finally {
      setActioning(null);
    }
  };

  const runConfirm = async () => {
    if (!confirm) return;
    setActioning(confirm.type === 'unfriend' ? `unfriend:${confirm.username}` : confirm.id);
    try {
      if (confirm.type === 'unfriend') {
        await api.unfriend(confirm.username);
        setCachedMessaging(confirm.username, {
          canMessage: false,
          friends: false,
          blockedByMe: false,
          blockedByThem: false,
        });
        await Promise.all([load(), refreshConversations()]);
      } else if (confirm.type === 'cancel') {
        await api.cancelFriendRequest(confirm.id);
        await load();
      } else {
        await api.rejectFriendRequest(confirm.id);
        await load();
      }
      setConfirm(null);
    } finally {
      setActioning(null);
    }
  };

  const hasAnything =
    requests.incoming.length > 0 || requests.outgoing.length > 0 || friends.length > 0;

  const confirmCopy =
    confirm?.type === 'unfriend'
      ? {
          title: `Unfriend ${confirm.username}?`,
          body: 'You can send a new request later. Your chat history stays on this phone.',
          label: 'Unfriend',
        }
      : confirm?.type === 'cancel'
        ? {
            title: `Cancel request to ${confirm.username}?`,
            body: 'They will no longer see this friend request.',
            label: 'Cancel request',
          }
        : confirm?.type === 'decline'
          ? {
              title: `Decline ${confirm.username}?`,
              body: 'They can send you another request later.',
              label: 'Decline',
            }
          : null;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={{ paddingBottom: spacing.xxl }}
      refreshControl={
        <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
      }>
      {!hasAnything ? (
        <EmptyState
          icon={<PeopleIcon color={colors.primary} size={32} />}
          title="No friends yet"
          subtitle="Use Search to find people and send a request."
        />
      ) : null}

      {requests.incoming.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Incoming</Text>
          {requests.incoming.map(req => (
            <View key={req.id} style={styles.row}>
              <Avatar name={req.fromUsername} size={52} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowName}>{req.fromUsername}</Text>
                <Text style={styles.rowSub}>Wants to connect</Text>
              </View>
              <View style={styles.actions}>
                <Button
                  title="Accept"
                  small
                  loading={actioning === req.id}
                  onPress={() => accept(req.id)}
                />
                <Button
                  title="Decline"
                  small
                  variant="ghost"
                  disabled={actioning === req.id}
                  onPress={() =>
                    setConfirm({
                      type: 'decline',
                      id: req.id,
                      username: req.fromUsername || 'this user',
                    })
                  }
                />
              </View>
            </View>
          ))}
        </>
      ) : null}

      {requests.outgoing.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Sent</Text>
          {requests.outgoing.map(req => (
            <View key={req.id} style={styles.row}>
              <Avatar name={req.toUsername} size={52} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowName}>{req.toUsername}</Text>
                <Text style={styles.rowSub}>Waiting for them</Text>
              </View>
              <Button
                title="Revert"
                small
                variant="ghost"
                loading={actioning === req.id}
                onPress={() =>
                  setConfirm({
                    type: 'cancel',
                    id: req.id,
                    username: req.toUsername || 'this user',
                  })
                }
              />
            </View>
          ))}
        </>
      ) : null}

      {friends.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>
            Friends <Text style={styles.count}>{friends.length}</Text>
          </Text>
          {friends.map(friend => (
            <View key={friend.username} style={styles.row}>
              <Pressable
                style={styles.friendOpen}
                disabled={!!actioning}
                onPress={() => {
                  void openFriendChat(friend.username);
                }}>
                <Avatar name={friend.username} size={52} />
                <View style={{ flex: 1 }}>
                  <Text style={styles.rowName}>{friend.username}</Text>
                  <Text style={styles.rowSub}>
                    {actioning === `chat:${friend.username}`
                      ? 'Opening chat…'
                      : 'Tap to open chat'}
                  </Text>
                </View>
                <ChevronRightIcon color={colors.textMuted} size={20} />
              </Pressable>
              <Button
                title="Unfriend"
                small
                variant="ghost"
                loading={actioning === `unfriend:${friend.username}`}
                disabled={!!actioning && actioning !== `unfriend:${friend.username}`}
                onPress={() => setConfirm({ type: 'unfriend', username: friend.username })}
              />
            </View>
          ))}
        </>
      ) : null}

      <ConfirmDialog
        visible={!!confirm}
        title={confirmCopy?.title || ''}
        body={confirmCopy?.body}
        onClose={() => setConfirm(null)}
        confirm={{
          label: confirmCopy?.label || 'Confirm',
          danger: true,
          loading: !!actioning,
          onPress: () => {
            void runConfirm();
          },
        }}
      />
    </ScrollView>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: 20,
    backgroundColor: c.background,
  },
  sectionTitle: {
    ...typo.small,
    fontWeight: '700',
    color: c.textMuted,
    textTransform: 'uppercase',
    letterSpacing: 0.7,
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
  },
  count: {
    color: c.textMuted,
    fontWeight: '400',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: spacing.md,
  },
  rowName: {
    ...typo.subheading,
  },
  rowSub: {
    ...typo.small,
    marginTop: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  friendOpen: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    minWidth: 0,
  },
});
}
