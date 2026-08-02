import React, { useCallback, useEffect, useState } from 'react';
import {
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { api, FriendRequestsResponse } from '../../core/api/endpoints';
import { useChat } from '../../core/state/ChatContext';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { PeopleIcon } from '../../components/icons';
import { colors, radius, spacing, typography } from '../../theme';

export function FriendsScreen() {
  const { refreshConversations } = useChat();
  const [requests, setRequests] = useState<FriendRequestsResponse>({ incoming: [], outgoing: [] });
  const [friends, setFriends] = useState<{ username: string }[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [actioning, setActioning] = useState<string | null>(null);

  const load = useCallback(async () => {
    const [reqs, frs] = await Promise.all([api.getFriendRequests(), api.getFriends()]);
    setRequests(reqs);
    setFriends(frs);
  }, []);

  useEffect(() => {
    load().catch(() => {});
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
      await Promise.all([load(), refreshConversations()]);
    } finally {
      setActioning(null);
    }
  };

  const reject = async (id: string) => {
    setActioning(id);
    try {
      await api.rejectFriendRequest(id);
      await load();
    } finally {
      setActioning(null);
    }
  };

  const unfriend = async (username: string) => {
    setActioning(`unfriend:${username}`);
    try {
      await api.unfriend(username);
      await Promise.all([load(), refreshConversations()]);
    } finally {
      setActioning(null);
    }
  };

  const hasAnything =
    requests.incoming.length > 0 || requests.outgoing.length > 0 || friends.length > 0;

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
          subtitle="Use the Search tab to find people and send them a friend request."
        />
      ) : null}

      {requests.incoming.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Incoming requests</Text>
          {requests.incoming.map(req => (
            <View key={req.id} style={styles.row}>
              <Avatar name={req.fromUsername} size={40} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowName}>{req.fromUsername}</Text>
                <Text style={styles.rowSub}>wants to be your friend</Text>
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
                  onPress={() => reject(req.id)}
                />
              </View>
            </View>
          ))}
        </>
      ) : null}

      {requests.outgoing.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>Sent requests</Text>
          {requests.outgoing.map(req => (
            <View key={req.id} style={styles.row}>
              <Avatar name={req.toUsername} size={40} />
              <View style={{ flex: 1 }}>
                <Text style={styles.rowName}>{req.toUsername}</Text>
                <Text style={styles.rowSub}>waiting for a response</Text>
              </View>
              <View style={styles.pendingBadge}>
                <Text style={styles.pendingBadgeText}>Pending</Text>
              </View>
            </View>
          ))}
        </>
      ) : null}

      {friends.length > 0 ? (
        <>
          <Text style={styles.sectionTitle}>
            Friends <Text style={styles.count}>({friends.length})</Text>
          </Text>
          {friends.map(friend => (
            <View key={friend.username} style={styles.row}>
              <Avatar name={friend.username} size={40} />
              <Text style={[styles.rowName, { flex: 1 }]}>{friend.username}</Text>
              <Button
                title="Unfriend"
                small
                variant="danger"
                loading={actioning === `unfriend:${friend.username}`}
                onPress={() => unfriend(friend.username)}
              />
            </View>
          ))}
        </>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    paddingHorizontal: spacing.lg,
  },
  sectionTitle: {
    ...typography.caption,
    fontWeight: '700',
    color: colors.textSecondary,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    fontSize: 12,
    marginTop: spacing.xl,
    marginBottom: spacing.sm,
  },
  count: {
    color: colors.textMuted,
    fontWeight: '400',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
    gap: spacing.md,
  },
  rowName: {
    ...typography.subheading,
  },
  rowSub: {
    ...typography.small,
    marginTop: 1,
  },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
  },
  pendingBadge: {
    backgroundColor: colors.background,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.borderStrong,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm - 1,
    borderRadius: radius.full,
  },
  pendingBadgeText: {
    color: colors.textSecondary,
    fontSize: 13,
    fontWeight: '600',
  },
});
