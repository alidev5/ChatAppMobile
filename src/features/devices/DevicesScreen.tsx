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
import { api, DeviceRecord } from '../../core/api/endpoints';
import { setForegroundSurface } from '../../core/push/fcm';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ScreenHeader } from '../../components/ScreenHeader';
import { PeopleIcon } from '../../components/icons';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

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
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const focused = useIsFocused();
  const [devices, setDevices] = useState<DeviceRecord[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pendingRevoke, setPendingRevoke] = useState<DeviceRecord | null>(null);

  const load = useCallback(async () => {
    const list = await api.getDevices();
    setDevices(list);
  }, []);

  useEffect(() => {
    load().catch(err => {
      setError(err instanceof Error ? err.message : 'Failed to load devices');
    });
  }, [load]);

  useEffect(() => {
    if (focused) setForegroundSurface('other');
  }, [focused]);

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
      <ScreenHeader title="Devices" onBack={onBack} />

      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={devices}
        keyExtractor={item => item.deviceId}
        contentContainerStyle={{ padding: 20, flexGrow: 1 }}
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
                onPress={() => setPendingRevoke(item)}
              />
            ) : (
              <View style={styles.currentBadge}>
                <Text style={styles.currentBadgeText}>Current</Text>
              </View>
            )}
          </View>
        )}
      />
      <ConfirmDialog
        visible={!!pendingRevoke}
        title="Sign out this device?"
        body={
          pendingRevoke
            ? `${pendingRevoke.deviceName || pendingRevoke.modelName || 'This device'} will need to be approved again.`
            : undefined
        }
        onClose={() => setPendingRevoke(null)}
        confirm={{
          label: 'Revoke',
          danger: true,
          loading: !!revoking,
          onPress: () => {
            const id = pendingRevoke?.deviceId;
            setPendingRevoke(null);
            if (id) void revoke(id);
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
  currentBadge: {
    backgroundColor: c.successSoft,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm - 1,
    borderRadius: radius.full,
  },
  currentBadgeText: {
    color: c.success,
    fontSize: 12,
    fontWeight: '700',
  },
});
}
