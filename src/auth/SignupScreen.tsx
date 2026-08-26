import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../core/state/SessionContext';
import { api } from '../core/api/endpoints';
import { AuthLayout } from './AuthLayout';
import { Button, Input } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

const USERNAME_RE = /^[a-zA-Z0-9_]{3,20}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Availability = 'idle' | 'checking' | 'available' | 'taken' | 'invalid';

export function SignupScreen({
  navigation,
}: {
  navigation: { navigate: (s: string, params?: object) => void };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { signup } = useSession();
  const [username, setUsername] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirm, setShowConfirm] = useState(false);
  const [availability, setAvailability] = useState<Availability>('idle');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Live username availability check, debounced.
  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const value = username.trim();
    if (!value) {
      setAvailability('idle');
      return;
    }
    if (!USERNAME_RE.test(value)) {
      setAvailability('invalid');
      return;
    }
    setAvailability('checking');
    debounceRef.current = setTimeout(async () => {
      try {
        const { available } = await api.checkUsername(value);
        setAvailability(available ? 'available' : 'taken');
      } catch {
        setAvailability('idle');
      }
    }, 400);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [username]);

  const availabilityHint = {
    idle: null,
    invalid: username ? '3-20 characters: letters, numbers, underscore' : null,
    checking: 'Checking availability…',
    available: 'Username is available',
    taken: 'Username is already taken',
  }[availability];

  const availabilityColor = {
    idle: colors.textMuted,
    invalid: colors.textMuted,
    checking: colors.textMuted,
    available: colors.success,
    taken: colors.danger,
  }[availability];

  const submit = async () => {
    const u = username.trim();
    const e = email.trim();
    if (!USERNAME_RE.test(u)) return setError('Enter a valid username (3-20 chars, letters/numbers/underscore)');
    if (availability === 'taken') return setError('That username is already taken');
    if (!EMAIL_RE.test(e)) return setError('Enter a valid email address');
    if (password.length < 8) return setError('Password must be at least 8 characters');
    if (password !== confirm) return setError("Passwords don't match");

    setError(null);
    setLoading(true);
    try {
      await signup(u, e, password, confirm);
      setLoading(false);
      navigation.navigate('VerificationPending', { email: e });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Signup failed');
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Create your account"
      subtitle="Pick a username your friends can find you by."
      onBack={() => navigation.navigate('Login')}>
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Input
        label="Username"
        value={username}
        onChangeText={setUsername}
        autoCapitalize="none"
        autoCorrect={false}
        placeholder="e.g. alex_dev"
        rightElement={
          availability === 'checking' ? (
            <ActivityIndicator size="small" color={colors.textMuted} />
          ) : availability === 'available' ? (
            <View style={[styles.statusDot, { backgroundColor: colors.success }]} />
          ) : availability === 'taken' ? (
            <View style={[styles.statusDot, { backgroundColor: colors.danger }]} />
          ) : null
        }
        hint={availabilityHint}
        hintColor={availabilityColor}
        error={null}
      />

      <Input
        label="Email"
        value={email}
        onChangeText={setEmail}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="email-address"
        placeholder="you@example.com"
      />
      <Input
        label="Password"
        value={password}
        onChangeText={setPassword}
        secureTextEntry={!showPassword}
        placeholder="At least 8 characters"
        rightElement={
          <Pressable onPress={() => setShowPassword(v => !v)} hitSlop={10}>
            <Text style={styles.toggle}>{showPassword ? 'Hide' : 'Show'}</Text>
          </Pressable>
        }
      />
      <Input
        label="Confirm password"
        value={confirm}
        onChangeText={setConfirm}
        secureTextEntry={!showConfirm}
        placeholder="Repeat your password"
        error={confirm && confirm !== password ? "Passwords don't match" : null}
        hint={confirm && confirm === password ? 'Passwords match' : null}
        hintColor={colors.success}
        rightElement={
          <Pressable onPress={() => setShowConfirm(v => !v)} hitSlop={10}>
            <Text style={styles.toggle}>{showConfirm ? 'Hide' : 'Show'}</Text>
          </Pressable>
        }
      />

      <Button
        title="Create account"
        onPress={submit}
        loading={loading}
        style={{ marginTop: spacing.sm }}
      />

      <View style={styles.footer}>
        <Text style={styles.footerText}>Already have an account? </Text>
        <Pressable onPress={() => navigation.navigate('Login')} hitSlop={8}>
          <Text style={styles.footerLink}>Sign in</Text>
        </Pressable>
      </View>
      <Pressable onPress={() => navigation.navigate('GhostHub')} hitSlop={8} style={styles.ghostEntry}>
        <Text style={styles.ghostEntryText}>Ghost Mode</Text>
        <Text style={styles.ghostEntryHint}>Skip signup. Timed chat that vanishes.</Text>
      </Pressable>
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
  toggle: {
    color: c.primary,
    fontWeight: '600',
    fontSize: 13,
  },
  statusDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
  footer: {
    flexDirection: 'row',
    justifyContent: 'center',
    marginTop: spacing.xl,
  },
  footerText: {
    color: c.textSecondary,
    fontSize: 14,
  },
  footerLink: {
    color: c.primary,
    fontWeight: '600',
    fontSize: 14,
  },
  ghostEntry: {
    marginTop: spacing.lg,
    alignItems: 'center',
    paddingVertical: spacing.md,
  },
  ghostEntryText: {
    color: c.textSecondary,
    fontWeight: '600',
    fontSize: 14,
  },
  ghostEntryHint: {
    color: c.textMuted,
    fontSize: 12,
    marginTop: 4,
  },
});
}
