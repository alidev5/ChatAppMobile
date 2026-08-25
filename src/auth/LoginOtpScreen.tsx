import React, { useEffect, useState } from 'react';
import { Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import { useSession } from '../core/state/SessionContext';
import { AuthLayout } from './AuthLayout';
import { LoginAttemptBanner } from './LoginAttemptBanner';
import { OTP_LENGTH, OtpBoxes } from './OtpBoxes';
import {
  formatMmSs,
  lockSecondsLeft,
  LOGIN_MAX_ATTEMPTS,
  parseLoginError,
} from './loginGuard';
import { Button } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

const DEFAULT_COOLDOWN = 60;

export function LoginOtpScreen({
  route,
  navigation,
}: {
  route: {
    params: {
      emailOrUsername: string;
      password: string;
      emailMasked: string;
      cooldownSeconds?: number;
    };
  };
  navigation: { navigate: (s: string, params?: object) => void; goBack: () => void };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { verifyLoginOtp, resendLoginOtp } = useSession();
  const { emailOrUsername, password, emailMasked, cooldownSeconds } = route.params;
  const [digits, setDigits] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [attemptsLeft, setAttemptsLeft] = useState<number | null>(null);
  const [maxAttempts, setMaxAttempts] = useState(LOGIN_MAX_ATTEMPTS);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(cooldownSeconds ?? DEFAULT_COOLDOWN);
  const [lockEndsAt, setLockEndsAt] = useState<number | null>(null);
  const [lockSeconds, setLockSeconds] = useState(0);
  const [masked, setMasked] = useState(emailMasked);
  const locked = lockSeconds > 0;

  useEffect(() => {
    if (secondsLeft <= 0 || locked) return undefined;
    const id = setInterval(() => {
      setSecondsLeft(v => (v <= 1 ? 0 : v - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [secondsLeft > 0, locked]);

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
        setError(null);
        setAttemptsLeft(null);
      }
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [lockEndsAt]);

  const applyGuard = (e: unknown) => {
    const parsed = parseLoginError(e);
    Keyboard.dismiss();
    setError(parsed.message);
    setAttemptsLeft(parsed.attemptsLeft);
    setMaxAttempts(parsed.maxAttempts);
    if (parsed.locked) {
      setLockEndsAt(Date.now() + parsed.retryAfter * 1000);
    }
  };

  const verify = async (codeOverride?: string) => {
    if (locked) return;
    const code = (codeOverride ?? digits.join('')).trim();
    if (code.length !== OTP_LENGTH) {
      setError('Enter the 6-digit code from your email');
      setAttemptsLeft(null);
      return;
    }
    setError(null);
    setNotice(null);
    setVerifying(true);
    try {
      const result = await verifyLoginOtp(emailOrUsername, password, code);
      if (result.status === 'needsApproval') {
        navigation.navigate('DeviceApproval', { message: result.message });
        return;
      }
      if (result.status === 'otpRequired') {
        setMasked(result.emailMasked);
        setSecondsLeft(result.cooldownSeconds);
        setDigits(Array(OTP_LENGTH).fill(''));
        setError('Please enter the new code we just sent.');
        return;
      }
      // On success SessionProvider sets user and the auth stack unmounts.
    } catch (e) {
      applyGuard(e);
    } finally {
      setVerifying(false);
    }
  };

  const resend = async () => {
    if (locked || secondsLeft > 0) return;
    setError(null);
    setNotice(null);
    setResending(true);
    try {
      const res = await resendLoginOtp(emailOrUsername, password);
      setMasked(res.emailMasked);
      setSecondsLeft(res.cooldownSeconds || DEFAULT_COOLDOWN);
      setDigits(Array(OTP_LENGTH).fill(''));
      setNotice('A new code was sent to your email.');
    } catch (err: unknown) {
      applyGuard(err);
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthLayout
      title="Check your email"
      subtitle={`We sent a 6-digit login code to ${masked || 'your email'}.`}
      onBack={() => navigation.goBack()}>
      <LoginAttemptBanner
        locked={locked}
        lockSeconds={lockSeconds}
        attemptsLeft={attemptsLeft}
        maxAttempts={maxAttempts}
        message={error}
      />
      {notice && !locked ? (
        <View style={styles.noticeBanner}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      <OtpBoxes
        digits={digits}
        onChangeDigits={setDigits}
        onComplete={code => verify(code)}
        autoFocus
        disabled={locked}
      />

      {!locked ? (
        <Text style={styles.countdown}>
          {secondsLeft > 0
            ? `Resend available in ${formatMmSs(secondsLeft)}`
            : 'You can resend the code now'}
        </Text>
      ) : null}

      <Button
        title="Verify"
        onPress={() => verify()}
        loading={verifying}
        disabled={locked}
        style={{ marginTop: spacing.sm }}
      />
      <Pressable
        onPress={resend}
        disabled={locked || secondsLeft > 0 || resending}
        hitSlop={10}
        style={styles.backLink}>
        <Text style={[styles.backLinkText, (locked || secondsLeft > 0) && { color: colors.textMuted }]}>
          {resending ? 'Sending…' : 'Resend code'}
        </Text>
      </Pressable>
    </AuthLayout>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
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
  backLink: {
    alignSelf: 'center',
    marginTop: spacing.xl,
  },
  backLinkText: {
    color: c.primary,
    fontWeight: '600',
    fontSize: 14,
  },
});
}
