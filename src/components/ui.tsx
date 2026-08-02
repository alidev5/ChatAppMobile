import React, { useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { colors, radius, spacing, typography, avatarColor, shadow } from '../theme';

// ---------- Button ----------

type ButtonProps = {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger';
  small?: boolean;
  style?: ViewStyle;
};

export function Button({
  title,
  onPress,
  loading,
  disabled,
  variant = 'primary',
  small,
  style,
}: ButtonProps) {
  const scale = useRef(new Animated.Value(1)).current;
  const isDisabled = disabled || loading;

  const animate = (to: number) =>
    Animated.spring(scale, { toValue: to, useNativeDriver: true, speed: 40, bounciness: 4 }).start();

  const palette = {
    primary: { bg: colors.primary, text: colors.textOnPrimary, border: 'transparent' },
    secondary: { bg: colors.primarySoft, text: colors.primary, border: colors.primarySoftBorder },
    ghost: { bg: 'transparent', text: colors.textSecondary, border: colors.border },
    danger: { bg: colors.dangerSoft, text: colors.danger, border: 'transparent' },
  }[variant];

  return (
    <Animated.View style={[{ transform: [{ scale }] }, style]}>
      <Pressable
        onPress={onPress}
        disabled={isDisabled}
        onPressIn={() => animate(0.97)}
        onPressOut={() => animate(1)}
        style={[
          styles.button,
          small && styles.buttonSmall,
          { backgroundColor: palette.bg, borderColor: palette.border },
          isDisabled && { opacity: 0.55 },
        ]}>
        {loading ? (
          <ActivityIndicator color={palette.text} size="small" />
        ) : (
          <Text
            style={[
              styles.buttonText,
              small && { fontSize: 14 },
              { color: palette.text },
            ]}>
            {title}
          </Text>
        )}
      </Pressable>
    </Animated.View>
  );
}

// ---------- Input ----------

type InputProps = TextInputProps & {
  label?: string;
  error?: string | null;
  hint?: string | null;
  hintColor?: string;
  rightElement?: React.ReactNode;
};

export function Input({ label, error, hint, hintColor, rightElement, style, ...props }: InputProps) {
  const [focused, setFocused] = React.useState(false);
  return (
    <View style={{ marginBottom: spacing.lg }}>
      {label ? <Text style={styles.inputLabel}>{label}</Text> : null}
      <View
        style={[
          styles.inputWrap,
          focused && { borderColor: colors.primary, backgroundColor: colors.surface },
          !!error && { borderColor: colors.danger },
        ]}>
        <TextInput
          {...props}
          style={[styles.input, style]}
          placeholderTextColor={colors.textMuted}
          onFocus={e => {
            setFocused(true);
            props.onFocus?.(e);
          }}
          onBlur={e => {
            setFocused(false);
            props.onBlur?.(e);
          }}
        />
        {rightElement}
      </View>
      {error ? (
        <Text style={styles.inputError}>{error}</Text>
      ) : hint ? (
        <Text style={[styles.inputHint, hintColor ? { color: hintColor } : null]}>{hint}</Text>
      ) : null}
    </View>
  );
}

// ---------- Avatar ----------

export function Avatar({ name, size = 44 }: { name: string; size?: number }) {
  const initials = name
    .split(/[\s_]+/)
    .map(part => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: avatarColor(name),
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <Text style={{ color: '#fff', fontWeight: '700', fontSize: size * 0.38 }}>{initials}</Text>
    </View>
  );
}

// ---------- Empty state ----------

export function EmptyState({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
}) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIconWrap}>{icon}</View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {subtitle ? <Text style={styles.emptySubtitle}>{subtitle}</Text> : null}
    </View>
  );
}

// ---------- Card ----------

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  return <View style={[styles.card, style]}>{children}</View>;
}

const styles = StyleSheet.create({
  button: {
    height: 52,
    borderRadius: radius.md,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
    borderWidth: StyleSheet.hairlineWidth,
  },
  buttonSmall: {
    height: 38,
    paddingHorizontal: spacing.lg,
    borderRadius: radius.sm + 2,
  },
  buttonText: {
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.2,
  },
  inputLabel: {
    ...typography.caption,
    fontWeight: '600',
    color: colors.textSecondary,
    marginBottom: spacing.sm - 2,
  },
  inputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1.5,
    borderColor: colors.border,
    borderRadius: radius.md,
    backgroundColor: colors.surface,
    paddingHorizontal: spacing.lg - 2,
  },
  input: {
    flex: 1,
    height: 52,
    fontSize: 15,
    color: colors.textPrimary,
  },
  inputError: {
    ...typography.small,
    color: colors.danger,
    marginTop: spacing.xs + 2,
  },
  inputHint: {
    ...typography.small,
    marginTop: spacing.xs + 2,
  },
  empty: {
    alignItems: 'center',
    paddingVertical: spacing.xxl * 2,
    paddingHorizontal: spacing.xl,
  },
  emptyIconWrap: {
    width: 72,
    height: 72,
    borderRadius: 36,
    backgroundColor: colors.primarySoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.lg,
  },
  emptyTitle: {
    ...typography.subheading,
    marginBottom: spacing.xs,
  },
  emptySubtitle: {
    ...typography.caption,
    textAlign: 'center',
    lineHeight: 19,
  },
  card: {
    backgroundColor: colors.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.border,
    ...shadow.card,
  },
});
