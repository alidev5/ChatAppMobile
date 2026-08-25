import React, { useRef } from 'react';
import {
  ActivityIndicator,
  Animated,
  Pressable,
  Text,
  TextInput,
  TextInputProps,
  View,
  ViewStyle,
} from 'react-native';
import { radius, spacing, avatarColor, makeTypography, makeShadow, type ColorTokens } from '../theme';
import { useColors, useTheme, useThemedStyles } from '../ThemeContext';

function makeStyles(c: ColorTokens) {
  const typography = makeTypography(c);
  const shadow = makeShadow(c.background === '#0B141A');
  return {
    button: {
      height: 52,
      borderRadius: radius.full,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      paddingHorizontal: spacing.xl,
      borderWidth: 0,
    },
    buttonSmall: {
      height: 36,
      paddingHorizontal: spacing.md + 2,
      borderRadius: radius.full,
    },
    buttonText: {
      fontSize: 16,
      fontWeight: '600' as const,
      letterSpacing: 0.15,
    },
    inputLabelRow: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      justifyContent: 'space-between' as const,
      marginBottom: spacing.sm - 2,
    },
    inputLabel: {
      ...typography.caption,
      fontWeight: '600' as const,
      color: c.textSecondary,
    },
    inputWrap: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      borderWidth: 1,
      borderColor: c.border,
      borderRadius: radius.lg,
      backgroundColor: c.surface,
      paddingHorizontal: spacing.lg,
    },
    input: {
      flex: 1,
      height: 52,
      fontSize: 15,
      color: c.textPrimary,
    },
    inputWrapDisabled: {
      backgroundColor: c.background,
      borderColor: c.border,
    },
    inputDisabled: {
      color: c.textMuted,
    },
    inputError: {
      ...typography.small,
      color: c.danger,
      marginTop: spacing.xs + 2,
    },
    inputHint: {
      ...typography.small,
      marginTop: spacing.xs + 2,
    },
    empty: {
      alignItems: 'center' as const,
      paddingVertical: spacing.xxl * 2,
      paddingHorizontal: spacing.xl,
    },
    emptyIconWrap: {
      width: 76,
      height: 76,
      borderRadius: 38,
      backgroundColor: c.primarySoft,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
      marginBottom: spacing.lg,
    },
    emptyTitle: {
      ...typography.subheading,
      marginBottom: spacing.xs,
    },
    emptySubtitle: {
      ...typography.caption,
      textAlign: 'center' as const,
      lineHeight: 19,
    },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      ...shadow.card,
    },
  };
}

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
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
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
          variant === 'ghost' ? { borderWidth: 1 } : { borderWidth: 0 },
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

type InputProps = TextInputProps & {
  label?: string;
  labelRight?: React.ReactNode;
  error?: string | null;
  hint?: string | null;
  hintColor?: string;
  rightElement?: React.ReactNode;
};

export function Input({
  label,
  labelRight,
  error,
  hint,
  hintColor,
  rightElement,
  style,
  ...props
}: InputProps) {
  const colors = useColors();
  const { isDark } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [focused, setFocused] = React.useState(false);
  const disabled = props.editable === false;
  return (
    <View style={{ marginBottom: spacing.lg }}>
      {label || labelRight ? (
        <View style={styles.inputLabelRow}>
          {label ? <Text style={styles.inputLabel}>{label}</Text> : <View />}
          {labelRight}
        </View>
      ) : null}
      <View
        style={[
          styles.inputWrap,
          focused && !disabled && !error && { borderColor: colors.primary, backgroundColor: colors.surface },
          !!error && !disabled && { borderColor: colors.danger },
          !error && !!hint && hintColor === colors.success && { borderColor: colors.success },
          disabled && styles.inputWrapDisabled,
        ]}>
        <TextInput
          {...props}
          editable={!disabled}
          keyboardAppearance={isDark ? 'dark' : 'default'}
          style={[styles.input, disabled && styles.inputDisabled, style]}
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

export function EmptyState({
  icon,
  title,
  subtitle,
}: {
  icon: React.ReactNode;
  title: string;
  subtitle?: string;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIconWrap}>{icon}</View>
      <Text style={styles.emptyTitle}>{title}</Text>
      {subtitle ? <Text style={styles.emptySubtitle}>{subtitle}</Text> : null}
    </View>
  );
}

export function Card({ children, style }: { children: React.ReactNode; style?: ViewStyle }) {
  const styles = useThemedStyles(makeStyles);
  return <View style={[styles.card, style]}>{children}</View>;
}
