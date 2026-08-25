import React, { useState } from 'react';
import { ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from '../../core/state/SessionContext';
import { useE2e } from '../../core/e2e/E2eContext';
import { rotateUserCache } from '../../core/offline/localDb';
import { Button } from '../../components/ui';
import { ConfirmDialog } from '../../components/ConfirmDialog';
import { ScreenHeader } from '../../components/ScreenHeader';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

export function SecurityScreen({ onBack }: { onBack: () => void }) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  const { rotate, pendingPhrase } = useE2e();
  const [phrase, setPhrase] = useState<string | null>(null);
  const [busy, setBusy] = useState<'e2e' | 'cache' | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<'e2e' | 'cache' | null>(null);

  const onRotateE2e = async () => {
    setBusy('e2e');
    setError(null);
    try {
      const next = await rotate();
      setPhrase(next);
      setNote('Write the new words down. Other phones need this phrase.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rotate key');
    } finally {
      setBusy(null);
    }
  };

  const onRotateCache = async () => {
    if (!user) return;
    setBusy('cache');
    setError(null);
    try {
      await rotateUserCache(user.id);
      setNote('This phone’s saved chats were rewritten with a new key.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not rotate cache key');
    } finally {
      setBusy(null);
    }
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScreenHeader title="Security" onBack={onBack} />
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <View style={styles.card}>
          <Text style={styles.cardKicker}>Recovery key</Text>
          <Text style={styles.cardTitle}>Rotate encryption key</Text>
          <Text style={styles.cardBody}>
            Only if this phone or your phrase may be leaked. Friends will use your new key for new messages.
          </Text>
          <Button title="Rotate key" onPress={() => setConfirm('e2e')} loading={busy === 'e2e'} variant="danger" />
        </View>

        {phrase || pendingPhrase ? (
          <View style={styles.phraseCard}>
            <Text style={styles.cardKicker}>New recovery phrase</Text>
            <Text style={styles.phrase}>{phrase || pendingPhrase}</Text>
          </View>
        ) : null}

        <View style={styles.card}>
          <Text style={styles.cardKicker}>This phone</Text>
          <Text style={styles.cardTitle}>Rotate local cache</Text>
          <Text style={styles.cardBody}>
            Rewrites chats saved on this device. Does not change other phones.
          </Text>
          <Button
            title="Rotate cache"
            onPress={() => setConfirm('cache')}
            loading={busy === 'cache'}
            variant="secondary"
          />
        </View>

        {note ? <Text style={styles.note}>{note}</Text> : null}
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
      <ConfirmDialog
        visible={confirm === 'e2e'}
        title="Rotate encryption key?"
        body="Friends will use your new key for new messages. Write the new phrase down. This cannot be undone."
        onClose={() => setConfirm(null)}
        confirm={{
          label: 'Rotate key',
          danger: true,
          loading: busy === 'e2e',
          onPress: () => {
            setConfirm(null);
            void onRotateE2e();
          },
        }}
      />
      <ConfirmDialog
        visible={confirm === 'cache'}
        title="Rotate cache on this phone?"
        body="Saved chats on this device will be rewritten. Other phones are not changed."
        onClose={() => setConfirm(null)}
        confirm={{
          label: 'Rotate cache',
          danger: true,
          loading: busy === 'cache',
          onPress: () => {
            setConfirm(null);
            void onRotateCache();
          },
        }}
      />
    </SafeAreaView>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  safe: { flex: 1, backgroundColor: c.background },
  body: { padding: 20, paddingBottom: spacing.xxl, gap: spacing.md },
  card: {
    backgroundColor: c.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
    padding: spacing.lg,
  },
  cardKicker: {
    ...typo.small,
    fontWeight: '700',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    marginBottom: 6,
  },
  cardTitle: {
    ...typo.subheading,
    marginBottom: 6,
  },
  cardBody: {
    ...typo.caption,
    lineHeight: 19,
    marginBottom: spacing.lg,
  },
  phraseCard: {
    backgroundColor: c.primarySoft,
    borderRadius: radius.lg,
    padding: spacing.lg,
  },
  phrase: { ...typo.body, fontWeight: '600', lineHeight: 26, color: c.textPrimary },
  note: { ...typo.small, color: c.success, paddingHorizontal: spacing.xs },
  error: { ...typo.small, color: c.danger, paddingHorizontal: spacing.xs },
});
}
