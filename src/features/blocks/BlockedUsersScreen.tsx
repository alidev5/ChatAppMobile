import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { api, BlockedUser } from '../../core/api/endpoints';
import { useSession } from '../../core/state/SessionContext';
import { loadAccountCache, saveAccountCache } from '../../core/offline/localDb';
import { writeGateFromDb } from '../../core/chat/messagingGate';
import { setForegroundSurface } from '../../core/push/fcm';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ScreenHeader } from '../../components/ScreenHeader';
import { PeopleIcon } from '../../components/icons';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

export function BlockedUsersScreen({ onBack }: { onBack: () => void }) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const focused = useIsFocused();
  const { user } = useSession();
  const [blocks, setBlocks] = useState<BlockedUser[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [unblocking, setUnblocking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingUnblock, setPendingUnblock] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const list = await api.listBlocks();
      setBlocks(list);
      setError(null);
      if (user) {
        const prev = await loadAccountCache(user.id);
        await saveAccountCache(user.id, {
          friends: prev?.friends || [],
          requests: prev?.requests || { incoming: [], outgoing: [] },
          blocks: list,
        });
      }
    } catch (err) {
      if (user) {
        const cached = await loadAccountCache(user.id);
        if (cached?.blocks?.length) {
          setBlocks(cached.blocks);
          setError(null);
          return;
        }
      }
      setError(err instanceof Error ? err.message : 'Failed to load blocked users');
    }
  }, [user]);

  useEffect(() => {
    if (user) {
      loadAccountCache(user.id)
        .then(cached => {
          if (cached?.blocks?.length) setBlocks(prev => (prev.length ? prev : cached.blocks));
        })
        .catch(() => {});
    }
    load().catch(() => {});
  }, [load, user]);

  useEffect(() => {
    if (focused) setForegroundSurface('other');
  }, [focused]);

  const onRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load blocked users');
    } finally {
      setRefreshing(false);
    }
  };

  const unblock = async (username: string | null) => {
    if (!username) return;
    setUnblocking(username);
    setError(null);
    try {
      const status = await api.unblockUser(username);
      if (user) await writeGateFromDb(user.id, status);
      setBlocks(prev => prev.filter(b => b.username !== username));
      void load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unblock user');
    } finally {
      setUnblocking(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScreenHeader title="Blocked" onBack={onBack} />

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={blocks}
        keyExtractor={item => item.id}
        contentContainerStyle={{ padding: 20, flexGrow: 1 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        ListEmptyComponent={
          <EmptyState
            icon={<PeopleIcon color={colors.primary} size={30} />}
            title="No blocked users"
            subtitle="People you block will show up here and won't be able to message you."
          />
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Avatar name={item.username || 'User'} size={42} />
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>{item.username || 'Unknown user'}</Text>
              <Text style={styles.meta}>
                Blocked {new Date(item.createdAt).toLocaleDateString()}
              </Text>
            </View>
            <Button
              title="Unblock"
              small
              variant="danger"
              loading={unblocking === item.username}
              onPress={() => setPendingUnblock(item.username)}
            />
          </View>
        )}
      />
      <ConfirmDialog
        visible={!!pendingUnblock}
        title={`Unblock ${pendingUnblock}?`}
        body="This removes your block. If they also blocked you, messaging stays off until they unblock too."
        onClose={() => setPendingUnblock(null)}
        confirm={{
          label: 'Unblock',
          loading: unblocking === pendingUnblock,
          onPress: () => {
            const name = pendingUnblock;
            setPendingUnblock(null);
            if (name) void unblock(name);
          },
        }}
      />
    </SafeAreaView>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: c.background,
  },
  errorBanner: {
    backgroundColor: c.dangerSoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  errorText: {
    color: c.danger,
    fontSize: 13,
    fontWeight: '500',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  name: {
    ...typo.subheading,
    marginBottom: 2,
  },
  meta: {
    ...typo.small,
  },
});
}
