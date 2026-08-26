import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronLeftIcon } from '../../components/icons';
import { getGhostDeviceId } from '../../core/ghost/device';
import { generateGhostKey, saveGhostKey } from '../../core/ghost/keys';
import { upsertLocalGhostRoom } from '../../core/ghost/local';
import { ghostApi } from '../../core/ghost/api';
import { GHOST_DURATIONS } from '../../core/ghost/wipe';
import { GhostDurationChips } from './GhostDurationChips';
import { G } from './ghostTheme';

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
      <Pressable onPress={onBack} hitSlop={12} style={styles.back}>
        <ChevronLeftIcon color={G.accent} size={20} />
        <Text style={styles.backText}>Back</Text>
      </Pressable>
      <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
        <Text style={styles.kicker}>New ghost chat</Text>
        <Text style={styles.title}>Initialize</Text>
        <Text style={styles.sub}>
          The name stays on this phone. You get an 8-digit code to share. When time runs out, it wipes everywhere.
        </Text>
        <Text style={styles.label}>Name on this phone</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Weekend plan"
          placeholderTextColor={G.mute}
          style={styles.input}
          autoCapitalize="sentences"
        />
        <Text style={styles.label}>How long</Text>
        <GhostDurationChips valueMs={durationMs} onChange={setDurationMs} />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable onPress={() => void submit()} disabled={busy} style={[styles.cta, busy && { opacity: 0.6 }]}>
          <Text style={styles.ctaText}>{busy ? 'Starting…' : 'Initialize'}</Text>
        </Pressable>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: G.bg },
  back: { flexDirection: 'row', alignItems: 'center', gap: 4, paddingHorizontal: 16, paddingVertical: 8 },
  backText: { color: G.accent, fontWeight: '600', fontSize: 14 },
  scroll: { paddingHorizontal: 20, paddingBottom: 32 },
  kicker: { color: G.accent, letterSpacing: 2, fontSize: 11, fontWeight: '700', textTransform: 'uppercase', marginTop: 8 },
  title: { color: G.text, fontSize: 32, fontWeight: '800', marginTop: 6 },
  sub: { color: G.mute, fontSize: 15, lineHeight: 22, marginTop: 8, marginBottom: 24 },
  label: { color: G.mute, fontSize: 12, fontWeight: '700', marginBottom: 8, marginTop: 8 },
  input: {
    backgroundColor: G.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: G.line,
    color: G.text,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 14,
    marginBottom: 8,
  },
  error: { color: G.danger, marginTop: 14, fontSize: 14 },
  cta: {
    marginTop: 24,
    backgroundColor: G.accent,
    borderRadius: 14,
    paddingVertical: 16,
    alignItems: 'center',
  },
  ctaText: { color: G.bg, fontWeight: '800', fontSize: 16 },
});
