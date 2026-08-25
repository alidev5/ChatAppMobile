import React, { useRef } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { radius, spacing, type ColorTokens, makeTypography } from '../theme';
import { useThemedStyles } from '../ThemeContext';

export const OTP_LENGTH = 6;

export function OtpBoxes({
  digits,
  onChangeDigits,
  onComplete,
  autoFocus,
  disabled,
}: {
  digits: string[];
  onChangeDigits: (next: string[]) => void;
  onComplete?: (code: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  const inputRefs = useRef<Array<TextInput | null>>([]);

  const setDigit = (index: number, value: string) => {
    if (disabled) return;
    const clean = value.replace(/\D/g, '');
    if (!clean) {
      const next = [...digits];
      next[index] = '';
      onChangeDigits(next);
      return;
    }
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
    if (onComplete && next.every(d => d) && next.join('').length === OTP_LENGTH) {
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
          editable={!disabled}
          autoFocus={autoFocus && !disabled && i === 0}
          style={[
            styles.otpBox,
            digits[i] ? styles.otpBoxFilled : null,
            disabled && styles.otpBoxDisabled,
          ]}
          textAlign="center"
        />
      ))}
    </View>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: spacing.sm,
    marginBottom: spacing.lg,
  },
  otpBox: {
    flex: 1,
    height: 52,
    borderWidth: 0,
    borderRadius: radius.md,
    backgroundColor: c.surfaceLow,
    fontSize: 20,
    fontWeight: '700',
    color: c.primary,
  },
  otpBoxFilled: {
    borderColor: c.primary,
    backgroundColor: c.primarySoft,
  },
  otpBoxDisabled: {
    backgroundColor: c.background,
    borderColor: c.border,
    color: c.textMuted,
  },
});
}
