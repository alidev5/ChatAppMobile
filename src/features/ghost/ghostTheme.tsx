import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
  type TextInputProps,
  type ViewStyle,
} from 'react-native';
import { ChevronLeftIcon } from '../../components/icons';
import { radius, spacing } from '../../theme';

/** Fog charcoal + quiet sage. Accent is used sparingly. */
export const G = {
  bg: '#0B1110',
  wash: '#0B1110',
  surface: '#131A18',
  surfaceLow: '#1A2220',
  composer: '#1C2522',
  card: '#151C1A',
  text: '#E8EDEC',
  secondary: '#8A9691',
  mute: '#66736E',
  accent: '#8FA89C',
  accentDim: 'rgba(143,168,156,0.14)',
  accentSoft: 'rgba(143,168,156,0.14)',
  border: '#24302C',
  borderStrong: '#2E3C37',
  line: '#24302C',
  mine: '#1C2A26',
  theirs: '#1A211F',
  danger: '#E07A7A',
  success: '#3D9B6A',
  link: '#A8C4B8',
  e2e: '#1A2218',
  e2eText: '#A8B59A',
  day: '#18211E',
};

export function GhostBack({ onPress, label = 'Back' }: { onPress: () => void; label?: string }) {
  return (
    <Pressable onPress={onPress} hitSlop={12} style={ui.back}>
      <ChevronLeftIcon color={G.accent} size={20} />
      <Text style={ui.backText}>{label}</Text>
    </Pressable>
  );
}

export function GhostField({
  label,
  hint,
  error,
  style,
  ...props
}: TextInputProps & { label?: string; hint?: string; error?: string | null }) {
  return (
    <View style={{ marginBottom: spacing.lg }}>
      {label ? <Text style={ui.label}>{label}</Text> : null}
      <View style={[ui.inputWrap, !!error && { borderColor: G.danger }]}>
        <TextInput
          {...props}
          placeholderTextColor={G.mute}
          style={[ui.input, style]}
          keyboardAppearance="dark"
        />
      </View>
      {error ? <Text style={ui.error}>{error}</Text> : hint ? <Text style={ui.hint}>{hint}</Text> : null}
    </View>
  );
}

export function GhostButton({
  title,
  onPress,
  loading,
  disabled,
  variant = 'primary',
  style,
}: {
  title: string;
  onPress: () => void;
  loading?: boolean;
  disabled?: boolean;
  variant?: 'primary' | 'secondary' | 'danger' | 'quiet';
  style?: ViewStyle;
}) {
  const off = disabled || loading;
  const palettes = {
    primary: { bg: G.accent, text: '#0B1110', border: 'transparent', bw: 0 },
    secondary: { bg: 'transparent', text: G.text, border: G.border, bw: 1 },
    danger: { bg: 'transparent', text: G.danger, border: 'transparent', bw: 0 },
    quiet: { bg: G.accentDim, text: G.accent, border: 'transparent', bw: 0 },
  }[variant];
  return (
    <Pressable
      onPress={onPress}
      disabled={off}
      style={({ pressed }) => [
        ui.btn,
        {
          backgroundColor: palettes.bg,
          borderColor: palettes.border,
          borderWidth: palettes.bw,
          opacity: off ? 0.5 : pressed ? 0.88 : 1,
        },
        style,
      ]}>
      {loading ? (
        <ActivityIndicator color={palettes.text} />
      ) : (
        <Text style={[ui.btnText, { color: palettes.text }]}>{title}</Text>
      )}
    </Pressable>
  );
}

export function GhostAvatar({ name, size = 48 }: { name: string; size?: number }) {
  const initials = name
    .split(/[\s_]+/)
    .map(p => p[0])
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
        backgroundColor: G.surfaceLow,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: G.border,
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      <Text style={{ color: G.accent, fontWeight: '600', fontSize: size * 0.34, letterSpacing: 0.4 }}>
        {initials || '·'}
      </Text>
    </View>
  );
}

export function GhostSheetHandle() {
  return <View style={ui.handle} />;
}

const ui = StyleSheet.create({
  back: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 20,
    paddingVertical: 10,
    gap: 4,
  },
  backText: { color: G.accent, fontSize: 14, fontWeight: '600' },
  label: {
    fontSize: 13,
    fontWeight: '600',
    color: G.secondary,
    marginBottom: 6,
  },
  inputWrap: {
    borderWidth: 1,
    borderColor: G.border,
    borderRadius: radius.lg,
    backgroundColor: G.surface,
    paddingHorizontal: spacing.lg,
  },
  input: {
    height: 52,
    fontSize: 15,
    color: G.text,
    fontWeight: '400',
  },
  hint: { fontSize: 12, color: G.mute, marginTop: 6, lineHeight: 17 },
  error: { fontSize: 12, color: G.danger, marginTop: 6 },
  btn: {
    height: 52,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: spacing.xl,
  },
  btnText: { fontSize: 16, fontWeight: '600', letterSpacing: 0.15 },
  handle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: G.borderStrong,
    marginBottom: 16,
  },
});
