import React, { useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ScreenHeader } from '../../components/ScreenHeader';
import { updatePrivacy, usePrivacy } from '../../core/privacy';
import { useTheme, useThemedStyles } from '../../ThemeContext';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';

function Toggle({ on, colors }: { on: boolean; colors: ColorTokens }) {
  return (
    <View
      pointerEvents="none"
      style={{
        width: 52,
        height: 32,
        borderRadius: 16,
        padding: 3,
        justifyContent: 'center',
        backgroundColor: on ? colors.primary : colors.borderStrong,
      }}>
      <View
        style={{
          width: 26,
          height: 26,
          borderRadius: 13,
          backgroundColor: colors.textOnPrimary,
          alignSelf: on ? 'flex-end' : 'flex-start',
        }}
      />
    </View>
  );
}

function SettingCard({
  kicker,
  title,
  body,
  on,
  onPress,
  styles,
  colors,
}: {
  kicker: string;
  title: string;
  body: string;
  on: boolean;
  onPress: () => void;
  styles: ReturnType<typeof makeStyles>;
  colors: ColorTokens;
}) {
  return (
    <Pressable
      onPress={onPress}
      android_ripple={{ color: colors.primarySoft }}
      style={({ pressed }) => [styles.card, pressed && { opacity: 0.92 }]}>
      <Text style={styles.cardKicker}>{kicker}</Text>
      <View style={styles.row}>
        <View style={{ flex: 1, paddingRight: spacing.md }}>
          <Text style={styles.cardTitle}>{title}</Text>
          <Text style={styles.cardBody}>{body}</Text>
        </View>
        <Toggle on={on} colors={colors} />
      </View>
    </Pressable>
  );
}

export function PrivacyScreen({ onBack }: { onBack: () => void }) {
  const privacy = usePrivacy();
  const { isDark, setDark, colors } = useTheme();
  const styles = useThemedStyles(makeStyles);
  const [error, setError] = useState<string | null>(null);

  const onToggle = (key: 'hideLastSeen' | 'hideOnline' | 'hideReadReceipts') => {
    setError(null);
    void updatePrivacy({ [key]: !privacy[key] }).catch(err => {
      setError(err instanceof Error ? err.message : 'Could not save privacy');
    });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <ScreenHeader title="Privacy" onBack={onBack} />
      <ScrollView
        contentContainerStyle={styles.body}
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled">
        <SettingCard
          kicker="Appearance"
          title="Dark mode"
          body="Dark charcoal theme for chats and menus."
          on={isDark}
          onPress={() => setDark(!isDark)}
          styles={styles}
          colors={colors}
        />
        <SettingCard
          kicker="Last seen"
          title="Show last seen"
          body="When this is off, people can’t see when you were last around. You also won’t see theirs. Chat still works as usual."
          on={!privacy.hideLastSeen}
          onPress={() => onToggle('hideLastSeen')}
          styles={styles}
          colors={colors}
        />
        <SettingCard
          kicker="Online"
          title="Show when you’re online"
          body="When this is off, people won’t see the green online dot. Direct files, typing, and chat still work."
          on={!privacy.hideOnline}
          onPress={() => onToggle('hideOnline')}
          styles={styles}
          colors={colors}
        />
        <SettingCard
          kicker="Read receipts"
          title="Send read receipts"
          body="When this is off, new messages stay on grey ticks. Unread still clears when you open the chat. Blue ticks that were already there stay blue."
          on={!privacy.hideReadReceipts}
          onPress={() => onToggle('hideReadReceipts')}
          styles={styles}
          colors={colors}
        />
        {error ? <Text style={styles.error}>{error}</Text> : null}
      </ScrollView>
    </SafeAreaView>
  );
}

function makeStyles(c: ColorTokens) {
  const typography = makeTypography(c);
  return {
    safe: { flex: 1, backgroundColor: c.background },
    body: { padding: 20, paddingBottom: spacing.xxl, gap: spacing.md },
    card: {
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.lg,
    },
    cardKicker: {
      ...typography.small,
      fontWeight: '700' as const,
      letterSpacing: 0.6,
      textTransform: 'uppercase' as const,
      marginBottom: 10,
      color: c.textMuted,
    },
    row: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
    },
    cardTitle: {
      ...typography.subheading,
      marginBottom: 6,
    },
    cardBody: {
      ...typography.caption,
      lineHeight: 19,
      marginBottom: 0,
    },
    error: { ...typography.small, color: c.danger, paddingHorizontal: spacing.xs },
  };
}
