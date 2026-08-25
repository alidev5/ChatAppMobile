import React, { useEffect, useState } from 'react';
import { CommonActions } from '@react-navigation/native';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { api } from '../core/api/endpoints';
import { AuthLayout } from './AuthLayout';
import { OTP_LENGTH, OtpBoxes } from './OtpBoxes';
import { Button, Input } from '../components/ui';
import { spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';
import { formatMmSs } from './loginGuard';

const DEFAULT_COOLDOWN = 60;

export function ResetPasswordScreen({
  route,
  navigation,
}: {
  route: {
    params: { email: string; emailMasked?: string; cooldownSeconds?: number };
  };
  navigation: {
    dispatch: (action: unknown) => void;
    navigate: (s: string, params?: object) => void;
  };
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { email, emailMasked, cooldownSeconds } = route.params;
  const [step, setStep] = useState<'otp' | 'password'>('otp');
  const [digits, setDigits] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [verifiedOtp, setVerifiedOtp] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resending, setResending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(cooldownSeconds ?? DEFAULT_COOLDOWN);

  useEffect(() => {
    if (secondsLeft <= 0) return undefined;
    const id = setInterval(() => setSecondsLeft(v => (v <= 1 ? 0 : v - 1)), 1000);
    return () => clearInterval(id);
  }, [secondsLeft > 0]);

  const goLogin = () =>
    navigation.dispatch(CommonActions.reset({ index: 0, routes: [{ name: 'Login' }] }));

  const verifyCode = async (code?: string) => {
    const otp = (code || digits.join('')).trim();
    if (otp.length !== OTP_LENGTH) {
      setError('Enter the 6-digit code from your email');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      await api.verifyResetOtp(email, otp);
      setVerifiedOtp(otp);
      setNotice(null);
      setStep('password');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Invalid or expired reset code');
    } finally {
      setLoading(false);
    }
  };

  const submitPassword = async () => {
    if (password.length < 8) {
      setError('Password must be at least 8 characters');
      return;
    }
    if (password !== confirm) {
      setError('Passwords do not match');
      return;
    }
    setError(null);
    setLoading(true);
    try {
      const res = await api.resetPassword(email, verifiedOtp, password);
      navigation.dispatch(
        CommonActions.reset({
          index: 0,
          routes: [{ name: 'Login', params: { notice: res.message } }],
        })
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not reset password');
    } finally {
      setLoading(false);
    }
  };

  const resend = async () => {
    if (secondsLeft > 0) return;
    setError(null);
    setResending(true);
    try {
      const res = await api.forgotPassword(email);
      setSecondsLeft(res.cooldownSeconds || DEFAULT_COOLDOWN);
      setDigits(Array(OTP_LENGTH).fill(''));
      setVerifiedOtp('');
      setStep('otp');
      setNotice('A new code was sent if that account exists.');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not resend code');
      const retry = (e as { retryAfter?: number })?.retryAfter;
      if (typeof retry === 'number' && retry > 0) setSecondsLeft(retry);
    } finally {
      setResending(false);
    }
  };

  const confirmMatch = !!confirm && confirm === password;
  const confirmMismatch = !!confirm && confirm !== password;

  if (step === 'otp') {
    return (
      <AuthLayout
        title="Enter reset code"
        subtitle={`We sent a 6-digit code to ${emailMasked || 'your email'}.`}
        onBack={goLogin}>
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

        <Text style={styles.label}>Reset code</Text>
        <OtpBoxes
          digits={digits}
          onChangeDigits={setDigits}
          autoFocus
          onComplete={code => {
            void verifyCode(code);
          }}
        />

        <Text style={styles.countdown}>
          {secondsLeft > 0
            ? `Resend available in ${formatMmSs(secondsLeft)}`
            : 'You can resend the code now'}
        </Text>

        <Button title="Verify code" onPress={() => void verifyCode()} loading={loading} />
        <Button
          title="Resend code"
          onPress={() => void resend()}
          loading={resending}
          disabled={secondsLeft > 0}
          variant="secondary"
          style={{ marginTop: spacing.md }}
        />
        <Pressable onPress={goLogin} hitSlop={10} style={styles.back}>
          <Text style={styles.backText}>Back to sign in</Text>
        </Pressable>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout
      title="Choose a new password"
      subtitle="Pick a new password for your account."
      onBack={() => {
        setStep('otp');
        setError(null);
      }}>
      {error ? (
        <View style={styles.errorBanner}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <Input
        label="New password"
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
        secureTextEntry={!showPassword}
        placeholder="Repeat your password"
        error={confirmMismatch ? 'Passwords do not match' : null}
        hint={confirmMatch ? 'Passwords match' : null}
        hintColor={colors.success}
      />

      <Button title="Update password" onPress={() => void submitPassword()} loading={loading} />
      <Pressable onPress={goLogin} hitSlop={10} style={styles.back}>
        <Text style={styles.backText}>Back to sign in</Text>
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
    label: {
      fontSize: 13,
      fontWeight: '600',
      color: c.textSecondary,
      marginBottom: 8,
    },
    toggle: {
      color: c.primary,
      fontWeight: '600',
      fontSize: 13,
    },
    countdown: {
      textAlign: 'center',
      color: c.textSecondary,
      fontSize: 14,
      fontWeight: '600',
      marginBottom: spacing.md,
      fontVariant: ['tabular-nums'],
    },
    back: {
      alignSelf: 'center',
      marginTop: spacing.xl,
    },
    backText: {
      color: c.primary,
      fontWeight: '600',
      fontSize: 14,
    },
  });
}
