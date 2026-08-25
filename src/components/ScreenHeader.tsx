import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { spacing, type ColorTokens } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';
import { ChevronLeftIcon } from './icons';

export function ScreenHeader({
  title,
  onBack,
  right,
}: {
  title: string;
  onBack?: () => void;
  right?: React.ReactNode;
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.header}>
      {onBack ? (
        <Pressable onPress={onBack} hitSlop={12} style={styles.side}>
          <ChevronLeftIcon color={colors.textPrimary} size={22} />
        </Pressable>
      ) : (
        <View style={styles.side} />
      )}
      <Text style={styles.title} numberOfLines={1}>
        {title}
      </Text>
      <View style={styles.side}>{right}</View>
    </View>
  );
}

function makeStyles(c: ColorTokens) {
  return {
    header: {
      flexDirection: 'row' as const,
      alignItems: 'center' as const,
      justifyContent: 'space-between' as const,
      minHeight: 52,
      paddingHorizontal: spacing.md,
      backgroundColor: c.surface,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: c.border,
    },
    side: {
      width: 44,
      height: 44,
      alignItems: 'center' as const,
      justifyContent: 'center' as const,
    },
    title: {
      flex: 1,
      textAlign: 'center' as const,
      fontSize: 17,
      fontWeight: '700' as const,
      color: c.textPrimary,
      letterSpacing: -0.3,
    },
  };
}
