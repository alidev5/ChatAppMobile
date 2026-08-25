import React, { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../core/api/endpoints';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordScreen({
  navigation,
}: {
  navigation: { navigate: (s: string, params?: object) => void; goBack: () => void };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const [email, setEmail] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    const value = email.trim();
    if (!EMAIL_RE.test(value)) {
      setError('Enter the email on your account');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await api.forgotPassword(value);
      navigation.navigate('ResetPassword', {
        email: value,
        emailMasked: res.emailMasked || value,
        cooldownSeconds: res.cooldownSeconds || 60,
      });
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not send reset code');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Forgot password"
      subtitle="Enter the email on your account. We’ll send a 6-digit code if it exists."
      onBack={() => navigation.goBack()}>
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      <Input
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        placeholder="you@example.com"
        returnKeyType="go"
        onSubmitEditing={() => {
          void submit();
        }}
      />
      <Button title="Send reset code" onPress={() => void submit()} loading={loading} />
    </AuthLayout>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  errorBanner: {
    backgroundColor: c.dangerSoft,
    borderRadius: 14,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: c.danger,
    fontSize: 13,
    fontWeight: '500',
  },
});
}
