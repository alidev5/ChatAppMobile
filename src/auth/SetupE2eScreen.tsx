import React, { useEffect, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AuthLayout } from './AuthLayout';
import { Button } from '../components/ui';
import { useE2e } from '../core/e2e/E2eContext';
import { radius, spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

export function SetupE2eScreen() {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { beginSetup, confirmSetup, pendingPhrase } = useE2e();
  const [phrase, setPhrase] = useState(pendingPhrase || '');
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const words = phrase.trim().split(/\s+/).filter(Boolean);

  useEffect(() => {
    if (!phrase) setPhrase(beginSetup());
  }, [beginSetup, phrase]);

  const onContinue = async () => {
    if (!saved) {
      setError('Confirm you wrote the words down');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await confirmSetup();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save keys');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Save your recovery phrase"
      subtitle="Write these 16 words on paper. You need them after a reinstall. We cannot reset them.">
      <View style={styles.card}>
        {words.map((word, i) => (
          <View key={`${word}-${i}`} style={styles.word}>
            <Text style={styles.wordIndex}>{i + 1}</Text>
            <Text style={styles.wordText}>{word}</Text>
          </View>
        ))}
      </View>
      <Pressable onPress={() => setSaved(v => !v)} style={styles.checkRow}>
        <View style={[styles.box, saved && styles.boxOn]} />
        <Text style={styles.checkText}>I wrote these words down and stored them safely</Text>
      </Pressable>
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Button title="Continue" onPress={onContinue} loading={busy} />
    </AuthLayout>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  card: {
    backgroundColor: c.surfaceLow,
    borderRadius: radius.lg,
    padding: spacing.md,
    marginBottom: spacing.xl,
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  word: {
    width: '47%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: c.background,
    borderRadius: radius.md,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  wordIndex: {
    ...typo.small,
    fontWeight: '700',
    width: 16,
  },
  wordText: {
    ...typo.body,
    fontWeight: '600',
  },
  checkRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    marginBottom: spacing.lg,
  },
  box: {
    width: 22,
    height: 22,
    borderRadius: 7,
    borderWidth: 2,
    borderColor: c.borderStrong,
  },
  boxOn: {
    backgroundColor: c.primary,
    borderColor: c.primary,
  },
  checkText: {
    ...typo.small,
    color: c.textSecondary,
    flex: 1,
  },
  error: {
    ...typo.small,
    color: c.danger,
    marginBottom: spacing.md,
  },
});
}
