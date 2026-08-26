import React, { useState } from 'react';
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { generateGhostKey, saveGhostKey } from '../../core/ghost/keys';
import { upsertLocalGhostRoom } from '../../core/ghost/local';
import { ghostApi } from '../../core/ghost/api';
import { spacing } from '../../theme';
import { GhostPinBoxes } from './GhostPinBoxes';
import { G, GhostBack, GhostButton, GhostField } from './ghostTheme';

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
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <GhostBack onPress={onBack} />
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <Text style={styles.title}>Join a chat</Text>
          <Text style={styles.subtitle}>
            The name is only on this phone. They will not see it. You will see when they are in this chat.
          </Text>
          <Text style={styles.label}>8-digit code</Text>
          <GhostPinBoxes
            digits={digits}
            onChangeDigits={next => {
              setDigits(next);
              if (error) setError(null);
            }}
            onComplete={code => void submit(code)}
            autoFocus
            disabled={busy}
          />
          <View style={{ height: spacing.xl }} />
          <GhostField
            label="Name on this phone"
            hint="Optional. Only you will see this."
            value={name}
            onChangeText={setName}
            placeholder="Ghost"
            autoCapitalize="sentences"
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          <GhostButton
            title={busy ? 'Joining…' : 'Join'}
            onPress={() => void submit()}
            loading={busy}
            disabled={busy}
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
  error: { color: G.danger, fontSize: 12, marginBottom: 12 },
});
