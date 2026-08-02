import React, { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSession } from '../core/state/SessionContext';
import { AuthLayout } from './AuthLayout';
import { Button } from '../components/ui';
import { colors, radius, spacing } from '../theme';

const DEFAULT_COOLDOWN = 60;
const OTP_LENGTH = 6;

function formatMmSs(total: number): string {
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function OtpBoxes({
  digits,
  onChangeDigits,
  onComplete,
  autoFocus,
}: {
  digits: string[];
  onChangeDigits: (next: string[]) => void;
  onComplete: (code: string) => void;
  autoFocus?: boolean;
}) {
  const inputRefs = useRef<Array<TextInput | null>>([]);

  const setDigit = (index: number, value: string) => {
    const clean = value.replace(/\D/g, '');
    if (!clean) {
      const next = [...digits];
      next[index] = '';
      onChangeDigits(next);
      return;
    }
    // Handles paste of multiple digits into a single box.
    const chars = clean.split('');
    const next = [...digits];
    let cursor = index;
    for (const ch of chars) {
      if (cursor >= OTP_LENGTH) break;
      next[cursor] = ch;
      cursor++;
    }
    onChangeDigits(next);
    const focusIndex = Math.min(cursor, OTP_LENGTH - 1);
    inputRefs.current[focusIndex]?.focus();
    if (next.every(d => d) && next.join('').length === OTP_LENGTH) {
      onComplete(next.join(''));
    }
  };

  const onKeyPress = (index: number, key: string) => {
    if (key === 'Backspace' && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
      const next = [...digits];
      next[index - 1] = '';
      onChangeDigits(next);
    }
  };

  return (
    <View style={styles.otpRow}>
      {Array.from({ length: OTP_LENGTH }).map((_, i) => (
        <TextInput
          key={i}
          ref={ref => {
            inputRefs.current[i] = ref;
          }}
          value={digits[i] || ''}
          onChangeText={text => setDigit(i, text)}
          onKeyPress={e => onKeyPress(i, e.nativeEvent.key)}
          keyboardType="number-pad"
          maxLength={i === 0 ? OTP_LENGTH : 1}
          autoFocus={autoFocus && i === 0}
          style={[styles.otpBox, digits[i] ? styles.otpBoxFilled : null]}
          textAlign="center"
        />
      ))}
    </View>
  );
}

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
  const { verifyLoginOtp, resendLoginOtp } = useSession();
  const { emailOrUsername, password, emailMasked, cooldownSeconds } = route.params;
  const [digits, setDigits] = useState<string[]>(Array(OTP_LENGTH).fill(''));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);
  const [resending, setResending] = useState(false);
  const [secondsLeft, setSecondsLeft] = useState(cooldownSeconds ?? DEFAULT_COOLDOWN);
  const [masked, setMasked] = useState(emailMasked);

  useEffect(() => {
    if (secondsLeft <= 0) return undefined;
    const id = setInterval(() => {
      setSecondsLeft(v => (v <= 1 ? 0 : v - 1));
    }, 1000);
    return () => clearInterval(id);
  }, [secondsLeft > 0]);

  const verify = async (codeOverride?: string) => {
    const code = (codeOverride ?? digits.join('')).trim();
    if (code.length !== OTP_LENGTH) {
      setError('Enter the 6-digit code from your email');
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
      setError(e instanceof Error ? e.message : 'Verification failed');
    } finally {
      setVerifying(false);
    }
  };

  const resend = async () => {
    if (secondsLeft > 0) return;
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
      const msg = err instanceof Error ? err.message : 'Could not resend code';
      setError(msg);
      const retry = (err as { retryAfter?: number })?.retryAfter;
      if (typeof retry === 'number' && retry > 0) setSecondsLeft(retry);
    } finally {
      setResending(false);
    }
  };

  return (
    <AuthLayout
      title="Check your email"
      subtitle={`We sent a 6-digit login code to ${masked || 'your email'}.`}>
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

      <OtpBoxes
        digits={digits}
        onChangeDigits={setDigits}
        onComplete={code => verify(code)}
        autoFocus
      />

      <Text style={styles.countdown}>
        {secondsLeft > 0 ? `Resend available in ${formatMmSs(secondsLeft)}` : 'You can resend the code now'}
      </Text>

      <Button
        title="Verify"
        onPress={() => verify()}
        loading={verifying}
        style={{ marginTop: spacing.sm }}
      />
      <Button
        title="Resend code"
        onPress={resend}
        loading={resending}
        disabled={secondsLeft > 0}
        variant="secondary"
        style={{ marginTop: spacing.md }}
      />
      <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={styles.backLink}>
        <Text style={styles.backLinkText}>Back</Text>
      </Pressable>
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
  noticeBanner: {
    backgroundColor: colors.successSoft,
    borderRadius: 10,
    padding: spacing.md,
    marginBottom: spacing.lg,
  },
  noticeText: {
    color: colors.success,
    fontSize: 13,
    fontWeight: '500',
  },
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  otpBox: {
    flex: 1,
    height: 52,
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    fontSize: 20,
    fontWeight: '700',
    color: colors.textPrimary,
  },
  otpBoxFilled: {
    borderColor: colors.primary,
    backgroundColor: colors.primarySoft,
  },
  countdown: {
    textAlign: 'center',
    color: colors.textSecondary,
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
    color: colors.primary,
    fontWeight: '600',
    fontSize: 14,
  },
});
