import React, { useCallback, useEffect, useState } from 'react';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { api, FriendRequestsResponse } from '../../core/api/endpoints';
import type { ConversationSummary } from '../../core/api/endpoints';
import { useChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { loadAccountCache, saveAccountCache } from '../../core/offline/localDb';
import { writeGateFromDb } from '../../core/chat/messagingGate';
import { onFriendLive } from '../../core/socket';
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
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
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
  const [friendQuery, setFriendQuery] = useState('');

  const load = useCallback(async () => {
    try {
      const [reqs, frs] = await Promise.all([api.getFriendRequests(), api.getFriends()]);
      setRequests(reqs);
      setFriends(frs);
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
      }
    }
  }, [user]);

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

  useEffect(() => {
    return onFriendLive(() => {
      load().catch(() => {});
    });
  }, [load]);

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
      const incoming = requests.incoming.find(r => r.id === id);
      setRequests(prev => ({
        ...prev,
        incoming: prev.incoming.filter(r => r.id !== id),
      }));
      if (incoming?.fromUsername) {
        setFriends(prev =>
          prev.some(f => f.username === incoming.fromUsername)
            ? prev
            : [...prev, { username: incoming.fromUsername }]
        );
        if (user) {
          await writeGateFromDb(user.id, {
            username: incoming.fromUsername,
            canMessage: true,
            friends: true,
            blockedByMe: false,
            blockedByThem: false,
          });
        }
      }
    } finally {
      setActioning(null);
    }
    void Promise.all([load(), refreshConversations()]);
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
    const current = confirm;
    setActioning(current.type === 'unfriend' ? `unfriend:${current.username}` : current.id);
    try {
      if (current.type === 'unfriend') {
        const status = await api.unfriend(current.username);
        if (user) await writeGateFromDb(user.id, status);
        setFriends(prev => prev.filter(f => f.username !== current.username));
      } else if (current.type === 'cancel') {
        await api.cancelFriendRequest(current.id);
        setRequests(prev => ({
          ...prev,
          outgoing: prev.outgoing.filter(r => r.id !== current.id),
        }));
      } else {
        await api.rejectFriendRequest(current.id);
        setRequests(prev => ({
          ...prev,
          incoming: prev.incoming.filter(r => r.id !== current.id),
        }));
      }
      setConfirm(null);
    } finally {
      setActioning(null);
    }
    void Promise.all([
      load(),
      current.type === 'unfriend' ? refreshConversations() : Promise.resolve(),
    ]);
  };

  const hasAnything =
    requests.incoming.length > 0 || requests.outgoing.length > 0 || friends.length > 0;
  const q = friendQuery.trim().toLowerCase();
  const visibleFriends = q
    ? friends.filter(f => f.username.toLowerCase().includes(q))
    : friends;
  const visibleIncoming = q
    ? requests.incoming.filter(r => (r.fromUsername || '').toLowerCase().includes(q))
    : requests.incoming;
  const visibleOutgoing = q
    ? requests.outgoing.filter(r => (r.toUsername || '').toLowerCase().includes(q))
    : requests.outgoing;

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
      ) : (
        <TextInput
          value={friendQuery}
          onChangeText={setFriendQuery}
          placeholder="Search friends"
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
          style={styles.search}
        />
      )}

      {visibleIncoming.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Incoming</Text>
          {visibleIncoming.map(req => (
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

      {visibleOutgoing.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Sent</Text>
          {visibleOutgoing.map(req => (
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

      {visibleFriends.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>
            Friends <Text style={styles.count}>{visibleFriends.length}</Text>
          </Text>
          {visibleFriends.map(friend => (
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

      {q &&
      visibleFriends.length === 0 &&
      visibleIncoming.length === 0 &&
      visibleOutgoing.length === 0 ? (
        <Text style={styles.rowSub}>No friends match “{friendQuery.trim()}”.</Text>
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
  search: {
    marginTop: spacing.md,
    marginBottom: spacing.sm,
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    paddingHorizontal: spacing.md,
    paddingVertical: 12,
    fontSize: 16,
    color: c.textPrimary,
  },
});
}
