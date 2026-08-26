import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../core/state/SessionContext';
import { AuthLayout } from './AuthLayout';
import { LoginAttemptBanner } from './LoginAttemptBanner';
import { lockSecondsLeft, LOGIN_MAX_ATTEMPTS, parseLoginError } from './loginGuard';
import { Button, Input } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

export function LoginScreen({
  navigation,
  route,
}: {
  navigation: { navigate: (s: string, params?: object) => void };
  route?: { params?: { notice?: string } };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { login } = useSession();
  const [emailOrUsername, setEmailOrUsername] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [notice, setNotice] = useState<string | null>(route?.params?.notice || null);
  const [message, setMessage] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [maxAttempts, setMaxAttempts] = useState(LOGIN_MAX_ATTEMPTS);
  const [lockEndsAt, setLockEndsAt] = useState<number | null>(null);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [loading, setLoading] = useState(false);

  const locked = lockSeconds > 0;

  useEffect(() => {
    if (route?.params?.notice) setNotice(route.params.notice);
  }, [route?.params?.notice]);

  useEffect(() => {
    if (!lockEndsAt) {
      setLockSeconds(0);
      return undefined;
    }
    const tick = () => {
      const left = lockSecondsLeft(lockEndsAt);
      setLockSeconds(left);
      if (left <= 0) {
        setLockEndsAt(null);
        setMessage(null);
        setAttemptsLeft(null);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [lockEndsAt]);

  const submit = async () => {
    if (locked || loading) return;
    if (!emailOrUsername.trim() || !password) {
      setMessage('Enter your email or username and password.');
      setAttemptsLeft(null);
      return;
    }
    setMessage(null);
    setNotice(null);
    setLoading(true);
    try {
      const result = await login(emailOrUsername.trim(), password);
      setAttemptsLeft(null);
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
    } catch (e) {
      const parsed = parseLoginError(e);
      Keyboard.dismiss();
      setMessage(parsed.message);
      setAttemptsLeft(parsed.attemptsLeft);
      setMaxAttempts(parsed.maxAttempts);
      if (parsed.locked) {
        setLockEndsAt(Date.now() + parsed.retryAfter * 1000);
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Welcome back"
      subtitle="Sign in to pick up your conversations right where you left off.">
      <LoginAttemptBanner
        locked={locked}
        lockSeconds={lockSeconds}
        attemptsLeft={attemptsLeft}
        maxAttempts={maxAttempts}
        message={message}
      />
      {notice && !locked && !message ? (
        <View style={styles.noticeBanner}>
          <Text style={styles.noticeText}>{notice}</Text>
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
        editable={!locked}
      />
      <Input
        label="Password"
        labelRight={
          <Pressable
            onPress={() => navigation.navigate('ForgotPassword')}
            hitSlop={10}
            disabled={locked}>
            <Text style={[styles.forgot, locked && styles.toggleDisabled]}>Forgot?</Text>
          </Pressable>
        }
        value={password}
        onChangeText={setPassword}
        secureTextEntry={!showPassword}
        placeholder="Your password"
        returnKeyType="go"
        onSubmitEditing={submit}
        editable={!locked}
        rightElement={
          <Pressable
            onPress={() => {
              if (!locked) setShowPassword(v => !v);
            }}
            hitSlop={10}
            disabled={locked}>
            <Text style={[styles.toggle, locked && styles.toggleDisabled]}>
              {showPassword ? 'Hide' : 'Show'}
            </Text>
          </Pressable>
        }
      />

      <Button
        title="Sign in"
        onPress={submit}
        loading={loading}
        disabled={locked}
        style={{ marginTop: spacing.sm }}
      />

      <View style={styles.footer}>
        <Text style={styles.footerText}>New here? </Text>
        <Pressable onPress={() => navigation.navigate('Signup')} hitSlop={8}>
          <Text style={styles.footerLink}>Create an account</Text>
        </Pressable>
      </View>
      <Pressable onPress={() => navigation.navigate('GhostHub')} hitSlop={8} style={styles.ghostEntry}>
        <Text style={styles.ghostEntryText}>Ghost Mode</Text>
        <Text style={styles.ghostEntryHint}>No account. Timed chat that vanishes.</Text>
      </Pressable>
    </AuthLayout>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  forgot: {
    color: c.primary,
    fontWeight: '600',
    fontSize: 13,
  },
  noticeBanner: {
    backgroundColor: c.successSoft,
    borderRadius: 14,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  noticeText: {
    color: c.success,
    fontSize: 13,
    fontWeight: '500',
  },
  toggle: {
    color: c.primary,
    fontWeight: '600',
    fontSize: 13,
  },
  toggleDisabled: {
    color: c.textMuted,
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
