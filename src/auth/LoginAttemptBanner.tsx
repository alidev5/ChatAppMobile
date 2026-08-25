import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Lock, TriangleAlert } from 'lucide-react-native';
import { radius, spacing, type ColorTokens, makeTypography } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';
import { formatMmSs } from './loginGuard';

export function LoginAttemptBanner({
  locked,
  lockSeconds,
  attemptsLeft,
  maxAttempts,
  message,
}: {
  locked: boolean;
  lockSeconds: number;
  attemptsLeft: number | null;
  maxAttempts: number;
  message: string | null;
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  if (locked && lockSeconds > 0) {
    return (
      <View style={styles.lockCard}>
        <View style={styles.lockIconWrap}>
          <Lock color={colors.danger} size={22} strokeWidth={2.1} />
        </View>
        <Text style={styles.lockTitle}>Too many attempts</Text>
        <Text style={styles.lockBody}>
          This network is paused for 15 minutes after five incorrect tries.
        </Text>
        <Text style={styles.lockClock}>{formatMmSs(lockSeconds)}</Text>
        <Text style={styles.lockHint}>Fields stay locked until this timer ends</Text>
      </View>
    );
  }

  if (!message) return null;

  const showDots = attemptsLeft != null && attemptsLeft >= 0;
  const used = showDots ? Math.max(0, maxAttempts - attemptsLeft) : 0;
  const lastTry = attemptsLeft === 1;
  const tone = lastTry || (attemptsLeft != null && attemptsLeft <= 2) ? 'danger' : 'warning';

  return (
    <View style={[styles.warnCard, tone === 'danger' ? styles.warnDanger : styles.warnAmber]}>
      <View style={styles.warnRow}>
        <TriangleAlert
          color={tone === 'danger' ? colors.danger : colors.warning}
          size={18}
          strokeWidth={2.2}
        />
        <View style={{ flex: 1 }}>
          <Text style={[styles.warnTitle, tone === 'danger' && { color: colors.danger }]}>
            {message}
          </Text>
          {showDots ? (
            <Text style={[styles.warnSub, tone === 'danger' && { color: colors.danger }]}>
              {lastTry
                ? 'Last attempt. One more mistake pauses this network for 15 minutes.'
                : `${attemptsLeft} of ${maxAttempts} attempts remaining`}
            </Text>
          ) : null}
        </View>
      </View>
      {showDots ? (
        <View style={styles.dots}>
          {Array.from({ length: maxAttempts }).map((_, i) => (
            <View
              key={i}
              style={[
                styles.dot,
                i < used
                  ? tone === 'danger'
                    ? styles.dotUsedDanger
                    : styles.dotUsed
                  : styles.dotFree,
              ]}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
  lockCard: {
    backgroundColor: c.dangerSoft,
    borderRadius: radius.lg,
    paddingVertical: spacing.xl,
    paddingHorizontal: spacing.lg,
    marginBottom: spacing.xl,
    alignItems: 'center',
  },
  lockIconWrap: {
    width: 44,
    height: 44,
    borderRadius: 22,
    backgroundColor: c.surface,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  lockTitle: {
    fontSize: 17,
    fontWeight: '700',
    color: c.textPrimary,
    letterSpacing: -0.3,
    marginBottom: 6,
  },
  lockBody: {
    fontSize: 14,
    lineHeight: 20,
    color: c.textSecondary,
    textAlign: 'center',
    marginBottom: spacing.md,
  },
  lockClock: {
    fontSize: 40,
    fontWeight: '700',
    color: c.danger,
    letterSpacing: -1,
    fontVariant: ['tabular-nums'],
  },
  lockHint: {
    marginTop: 6,
    fontSize: 12,
    fontWeight: '600',
    color: c.textMuted,
  },
  warnCard: {
    borderRadius: radius.lg,
    padding: spacing.md + 2,
    marginBottom: spacing.lg,
  },
  warnAmber: {
    backgroundColor: c.warningSoft,
  },
  warnDanger: {
    backgroundColor: c.dangerSoft,
  },
  warnRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm + 2,
  },
  warnTitle: {
    fontSize: 14.5,
    fontWeight: '700',
    color: c.warning,
    letterSpacing: -0.2,
  },
  warnSub: {
    marginTop: 3,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: '500',
    color: c.warning,
  },
  dots: {
    flexDirection: 'row',
    gap: 6,
    marginTop: spacing.md,
    marginLeft: 26,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  dotUsed: {
    backgroundColor: c.warning,
  },
  dotUsedDanger: {
    backgroundColor: c.danger,
  },
  dotFree: {
    backgroundColor: 'rgba(16,24,40,0.12)',
  },
});
}
