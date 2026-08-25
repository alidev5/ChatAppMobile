import React, { useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '../components/ui';
import { useE2e } from '../core/e2e/E2eContext';
import { type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

export function RestoreE2eScreen() {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { restore } = useE2e();
  const [phrase, setPhrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const onRestore = async () => {
    setBusy(true);
    setError(null);
    try {
      await restore(phrase);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore keys');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AuthLayout
      title="Enter recovery phrase"
      subtitle="Type the 16 words you saved. This unlocks your chats on this phone.">
      <Input
        label="Recovery phrase"
        value={phrase}
        onChangeText={setPhrase}
        autoCapitalize="none"
        autoCorrect={false}
        multiline
        placeholder="word word word …"
      />
      {error ? <Text style={styles.error}>{error}</Text> : null}
      <Button title="Unlock chats" onPress={onRestore} loading={busy} disabled={!phrase.trim()} />
    </AuthLayout>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  error: {
    ...typo.small,
    color: c.danger,
    marginBottom: 12,
  },
});
}
