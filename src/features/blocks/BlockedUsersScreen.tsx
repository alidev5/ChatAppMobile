import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, BlockedUser } from '../../core/api/endpoints';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { ChevronLeftIcon, PeopleIcon } from '../../components/icons';
import { colors, radius, spacing, typography } from '../../theme';

export function BlockedUsersScreen({ onBack }: { onBack: () => void }) {
  const [blocks, setBlocks] = useState<BlockedUser[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [unblocking, setUnblocking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await api.listBlocks();
    setBlocks(list);
  }, []);

  useEffect(() => {
    load().catch(err => {
      setError(err instanceof Error ? err.message : 'Failed to load blocked users');
    });
  }, [load]);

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
      await api.unblockUser(username);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not unblock user');
    } finally {
      setUnblocking(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12} style={styles.backButton}>
          <ChevronLeftIcon color={colors.textPrimary} size={22} />
        </Pressable>
        <Text style={styles.headerTitle}>Blocked</Text>
        <View style={{ width: 36 }} />
      </View>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={blocks}
        keyExtractor={item => item.id}
        contentContainerStyle={{ padding: spacing.lg, flexGrow: 1 }}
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
              onPress={() => unblock(item.username)}
            />
          </View>
        )}
      />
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
    justifyContent: 'space-between',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm + 2,
    backgroundColor: colors.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.border,
  },
  backButton: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  errorBanner: {
    backgroundColor: colors.dangerSoft,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '500',
  },
  card: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    padding: spacing.md,
    marginBottom: spacing.sm,
  },
  name: {
    ...typography.subheading,
    marginBottom: 2,
  },
  meta: {
    ...typography.small,
  },
});
