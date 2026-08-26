import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, TextInput } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronLeftIcon } from '../../components/icons';
import { generateGhostKey, saveGhostKey } from '../../core/ghost/keys';
import { upsertLocalGhostRoom } from '../../core/ghost/local';
import { ghostApi } from '../../core/ghost/api';
import { GhostPinBoxes } from './GhostPinBoxes';
import { G } from './ghostTheme';

export function GhostJoinScreen({
  onBack,
  onJoined,
}: {
  onBack: () => void;
  onJoined: (roomId: string, token: string) => void;
}) {
  const [digits, setDigits] = useState<string[]>(Array(8).fill(''));
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const submit = async (codeOverride?: string) => {
    const code = (codeOverride || digits.join('')).replace(/\D/g, '');
    if (code.length !== 8) {
      setError('Enter the 8-digit code');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const key = generateGhostKey();
      const joined = await ghostApi.join({ code, publicKey: key.publicKey });
      await saveGhostKey(joined.room.id, key);
      await upsertLocalGhostRoom({
        roomId: joined.room.id,
        localName: name.trim() || `Ghost · ${code}`,
        memberId: joined.memberId,
        ordinal: joined.ordinal,
        token: joined.token,
        expiresAt: joined.room.expiresAt,
        createdAt: joined.room.createdAt,
        otherPublicKey: joined.otherPublicKey,
        otherMemberId: joined.otherMemberId,
        otherOrdinal: joined.otherOrdinal,
        unreadCount: 0,
      });
      onJoined(joined.room.id, joined.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not join');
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
        <Text style={styles.kicker}>Enter code</Text>
        <Text style={styles.title}>Join</Text>
        <Text style={styles.sub}>
          The name is only on this phone. They will not see it. You will see when they are in this chat.
        </Text>
        <Text style={styles.label}>8-digit code</Text>
        <GhostPinBoxes
          digits={digits}
          onChangeDigits={setDigits}
          onComplete={code => void submit(code)}
          autoFocus
          disabled={busy}
        />
        <Text style={[styles.label, { marginTop: 20 }]}>Name on this phone (optional)</Text>
        <TextInput
          value={name}
          onChangeText={setName}
          placeholder="Ghost"
          placeholderTextColor={G.mute}
          style={styles.input}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
        <Pressable onPress={() => void submit()} disabled={busy} style={[styles.cta, busy && { opacity: 0.6 }]}>
          <Text style={styles.ctaText}>{busy ? 'Joining…' : 'Join'}</Text>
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
  label: { color: G.mute, fontSize: 12, fontWeight: '700', marginBottom: 10 },
  input: {
    backgroundColor: G.card,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: G.line,
    color: G.text,
    fontSize: 16,
    paddingHorizontal: 14,
    paddingVertical: 14,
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
