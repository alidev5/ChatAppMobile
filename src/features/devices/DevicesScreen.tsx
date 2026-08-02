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
import { api, DeviceRecord } from '../../core/api/endpoints';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { ChevronLeftIcon, PeopleIcon } from '../../components/icons';
import { colors, radius, spacing, typography } from '../../theme';

function formatWhen(iso: string | null): string {
  if (!iso) return 'Unknown';
  return new Date(iso).toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function DevicesScreen({ onBack }: { onBack: () => void }) {
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    const list = await api.getDevices();
    setDevices(list);
  }, []);

  useEffect(() => {
    load().catch(err => {
      setError(err instanceof Error ? err.message : 'Failed to load devices');
    });
  }, [load]);

  const onRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load devices');
    } finally {
      setRefreshing(false);
    }
  };

  const revoke = async (deviceId: string) => {
    setRevoking(deviceId);
    setError(null);
    try {
      await api.revokeDevice(deviceId);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not revoke device');
    } finally {
      setRevoking(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={onBack} hitSlop={12} style={styles.backButton}>
          <ChevronLeftIcon color={colors.textPrimary} size={22} />
        </Pressable>
        <Text style={styles.headerTitle}>Devices</Text>
        <View style={{ width: 36 }} />
      </View>

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={devices}
        keyExtractor={item => item.deviceId}
        contentContainerStyle={{ padding: spacing.lg, flexGrow: 1 }}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />
        }
        ListEmptyComponent={
          <EmptyState
            icon={<PeopleIcon color={colors.primary} size={30} />}
            title="No devices"
            subtitle="Approved devices that can access your account will appear here."
          />
        }
        renderItem={({ item }) => (
          <View style={styles.card}>
            <Avatar name={item.deviceName || item.modelName || 'Device'} size={42} />
            <View style={{ flex: 1 }}>
              <Text style={styles.name}>
                {item.deviceName || item.modelName || 'Device'}
                {item.current ? ' · This device' : ''}
              </Text>
              <Text style={styles.meta}>
                {[item.osType, item.osVersion].filter(Boolean).join(' ')}
              </Text>
              <Text style={styles.meta}>Last used {formatWhen(item.lastUsedAt)}</Text>
            </View>
            {!item.current ? (
              <Button
                title="Revoke"
                small
                variant="danger"
                loading={revoking === item.deviceId}
                onPress={() => revoke(item.deviceId)}
              />
            ) : (
              <View style={styles.currentBadge}>
                <Text style={styles.currentBadgeText}>Current</Text>
              </View>
            )}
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
  currentBadge: {
    backgroundColor: colors.successSoft,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm - 1,
    borderRadius: radius.full,
  },
  currentBadgeText: {
    color: colors.success,
    fontSize: 12,
    fontWeight: '700',
  },
});
