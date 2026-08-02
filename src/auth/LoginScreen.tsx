import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../core/state/SessionContext';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '../components/ui';
import { colors, spacing } from '../theme';

export function LoginScreen({
  navigation,
}: {
  navigation: { navigate: (s: string, params?: object) => void };
}) {
  const { login } = useSession();
  const [emailOrUsername, setEmailOrUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if (!emailOrUsername.trim() || !password) {
      setError('Please fill in both fields');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const result = await login(emailOrUsername.trim(), password);
      if (result.status === 'otpRequired') {
        navigation.navigate('LoginOtp', {
          emailOrUsername: result.emailOrUsername,
          password: result.password,
          emailMasked: result.emailMasked,
          cooldownSeconds: result.cooldownSeconds,
        });
        return;
      }
      if (result.status === 'needsApproval') {
        navigation.navigate('DeviceApproval', { message: result.message });
        return;
      }
      // On success SessionProvider sets user and the auth stack unmounts.
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Login failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout title="Welcome back" subtitle="Sign in to pick up your conversations right where you left off.">
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Input
        label="Email or username"
        value={emailOrUsername}
        onChangeText={setEmailOrUsername}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="you@example.com"
        returnKeyType="next"
      />
      <Input
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry={!showPassword}
        placeholder="Your password"
        returnKeyType="go"
        onSubmitEditing={submit}
        rightElement={
          <Pressable onPress={() => setShowPassword(v => !v)} hitSlop={10}>
            <Text style={styles.toggle}>{showPassword ? 'Hide' : 'Show'}</Text>
          </Pressable>
        }
      />

      <Button title="Sign in" onPress={submit} loading={loading} style={{ marginTop: spacing.sm }} />

      <View style={styles.footer}>
        <Text style={styles.footerText}>New here? </Text>
        <Pressable onPress={() => navigation.navigate('Signup')} hitSlop={8}>
          <Text style={styles.footerLink}>Create an account</Text>
        </Pressable>
      </View>
    </AuthLayout>
  );
}

const styles = StyleSheet.create({
  errorBanner: {
    backgroundColor: colors.dangerSoft,
    borderRadius: 10,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  errorText: {
    color: colors.danger,
    fontSize: 13,
    fontWeight: '500',
  },
  toggle: {
    color: colors.primary,
    fontWeight: '600',
    fontSize: 13,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing.xl,
  },
  footerText: {
    color: colors.textSecondary,
    fontSize: 14,
  },
  footerLink: {
    color: colors.primary,
    fontWeight: '600',
    fontSize: 14,
  },
});
