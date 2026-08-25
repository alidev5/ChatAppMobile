import React, { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { api } from '../core/api/endpoints';
import { AuthLayout } from './AuthLayout';
import { Button } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

const COOLDOWN = 60;

function formatMmSs(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function VerificationPendingScreen({
  route,
  navigation,
}: {
  route: { params: { email: string } };
  navigation: { navigate: (s: string, params?: object) => void; goBack?: () => void };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const email = route.params?.email || '';
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Start cooldown immediately — signup already sent the first email.
  const [secondsLeft, setSecondsLeft] = useState(COOLDOWN);

  useEffect(() => {
    if (secondsLeft <= 0) return undefined;
    const id = setInterval(() => {
      setSecondsLeft(v => (v <= 1 ? 0 : v - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [secondsLeft > 0]);

  const resend = async () => {
    if (!email || secondsLeft > 0) return;
    setError(null);
    setNotice(null);
    setLoading(true);
    try {
      const res = await api.sendVerificationEmail(email);
      setNotice(res.message || 'Verification email sent.');
      setSecondsLeft(res.cooldownSeconds || COOLDOWN);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not resend email';
      setError(msg);
      const retry = (err as { retryAfter?: number })?.retryAfter;
      if (typeof retry === 'number' && retry > 0) setSecondsLeft(retry);
    } finally {
      setLoading(false);
    }
  };

  return (
    <AuthLayout
      title="Verify your email"
      subtitle={`We sent a verification link to ${email || 'your inbox'}. Open it, then come back and sign in.`}
      onBack={() => navigation.navigate('Login')}>
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}
      {notice ? (
        <View style={styles.noticeBanner}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      <Text style={secondsLeft > 0 ? styles.countdown : styles.countdownReady}>
        {secondsLeft > 0 ? `Resend available in ${formatMmSs(secondsLeft)}` : 'You can resend the email now'}
      </Text>

      <Button
        title="Resend verification email"
        onPress={resend}
        loading={loading}
        disabled={secondsLeft > 0}
      />
      <Button
        title="Back to sign in"
        variant="secondary"
        onPress={() => navigation.navigate('Login')}
        style={{ marginTop: spacing.md }}
      />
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
  countdown: {
    textAlign: 'center',
    color: c.textSecondary,
    fontSize: 14,
    fontWeight: '600',
    marginBottom: spacing.md,
    fontVariant: ['tabular-nums'],
  },
  countdownReady: {
    textAlign: 'center',
    color: c.success,
    fontSize: 14,
    fontWeight: '600',
    marginBottom: spacing.md,
  },
});
}
