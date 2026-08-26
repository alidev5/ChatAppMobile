import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { getGhostDeviceId } from '../../core/ghost/device';
import { generateGhostKey, saveGhostKey } from '../../core/ghost/keys';
import { upsertLocalGhostRoom } from '../../core/ghost/local';
import { ghostApi } from '../../core/ghost/api';
import { GHOST_DURATIONS } from '../../core/ghost/wipe';
import { spacing } from '../../theme';
import { GhostDurationChips } from './GhostDurationChips';
import { G, GhostBack, GhostButton, GhostField } from './ghostTheme';

export function GhostStartScreen({
  onBack,
  onCreated,
}: {
  onBack: () => void;
  onCreated: (roomId: string, token: string) => void;
}) {
  const [name, setName] = useState('');
  const [durationMs, setDurationMs] = useState(GHOST_DURATIONS[1].ms);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async () => {
    const localName = name.trim();
    if (!localName) {
      setError('Give this chat a name only you will see');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const key = generateGhostKey();
      const creatorHash = await getGhostDeviceId();
      const created = await ghostApi.create({
        creatorHash,
        publicKey: key.publicKey,
        durationMs,
      });
      await saveGhostKey(created.id, key);
      await upsertLocalGhostRoom({
        roomId: created.id,
        localName,
        memberId: created.memberId,
        ordinal: created.ordinal,
        token: created.token,
        expiresAt: created.expiresAt,
        createdAt: created.createdAt,
        joinCode: created.joinCode,
        unreadCount: 0,
      });
      onCreated(created.id, created.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start ghost chat');
    } finally {
      setBusy(false);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <GhostBack onPress={onBack} />
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Start a chat</Text>
          <Text style={styles.subtitle}>
            The name stays on this phone. You get an 8-digit code. When time runs out, it wipes everywhere.
          </Text>
          <GhostField
            label="Name on this phone"
            value={name}
            onChangeText={t => {
              setName(t);
              if (error) setError(null);
            }}
            placeholder="Weekend plan"
            autoCapitalize="sentences"
          />
          <Text style={styles.label}>Duration</Text>
          <GhostDurationChips valueMs={durationMs} onChange={setDurationMs} />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <GhostButton
            title={busy ? 'Starting…' : 'Start'}
            onPress={() => void submit()}
            loading={busy}
            style={{ marginTop: error ? spacing.md : spacing.xl }}
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: G.bg },
  scroll: { paddingHorizontal: 20, paddingBottom: 40 },
  title: {
    fontSize: 28,
    fontWeight: '700',
    color: G.text,
    letterSpacing: -0.8,
    marginBottom: 8,
  },
  subtitle: {
    fontSize: 15,
    lineHeight: 22,
    color: G.secondary,
    marginBottom: 28,
  },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: G.secondary,
    marginBottom: 6,
  },
  error: { color: G.danger, fontSize: 13, marginTop: 16 },
});
