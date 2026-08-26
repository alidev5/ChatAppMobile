import React, { useRef } from 'react';
import { StyleSheet, TextInput, View } from 'react-native';
import { radius } from '../../theme';
import { G } from './ghostTheme';

const LEN = 8;

export function GhostPinBoxes({
  digits,
  onChangeDigits,
  onComplete,
  autoFocus,
  disabled,
  readOnly,
}: {
  digits: string[];
  onChangeDigits?: (next: string[]) => void;
  onComplete?: (code: string) => void;
  autoFocus?: boolean;
  disabled?: boolean;
  readOnly?: boolean;
}) {
  const refs = useRef<Array<TextInput | null>>([]);
  const locked = disabled || readOnly;

  const setDigit = (index: number, value: string) => {
    if (locked || !onChangeDigits) return;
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
      if (cursor >= LEN) break;
      next[cursor] = ch;
      cursor += 1;
    }
    onChangeDigits(next);
    refs.current[Math.min(cursor, LEN - 1)]?.focus();
    if (onComplete && next.every(d => d) && next.join('').length === LEN) onComplete(next.join(''));
  };

  return (
    <View style={styles.row}>
      {Array.from({ length: LEN }).map((_, i) => (
        <TextInput
          key={i}
          ref={r => {
            refs.current[i] = r;
          }}
          value={digits[i] || ''}
          onChangeText={t => setDigit(i, t)}
          onKeyPress={e => {
            if (e.nativeEvent.key === 'Backspace' && !digits[i] && i > 0 && onChangeDigits) {
              refs.current[i - 1]?.focus();
              const next = [...digits];
              next[i - 1] = '';
              onChangeDigits(next);
            }
          }}
          keyboardType="number-pad"
          keyboardAppearance="dark"
          maxLength={i === 0 ? LEN : 1}
          editable={!locked}
          autoFocus={!!autoFocus && !locked && i === 0}
          style={[styles.box, digits[i] ? styles.filled : null]}
          textAlign="center"
        />
      ))}
    </View>
  );
}

export function codeToDigits(code: string): string[] {
  const d = String(code || '')
    .replace(/\D/g, '')
    .slice(0, LEN)
    .split('');
  while (d.length < LEN) d.push('');
  return d;
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', justifyContent: 'space-between', gap: 6 },
  box: {
    flex: 1,
    height: 52,
    borderRadius: radius.md,
    backgroundColor: G.surfaceLow,
    fontSize: 20,
    fontWeight: '600',
    color: G.text,
  },
  filled: {
    backgroundColor: G.accentDim,
  },
});
