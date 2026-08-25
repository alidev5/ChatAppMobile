import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Line, Path } from 'react-native-svg';
import { type ColorTokens } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

export function ChappMark({ size = 72 }: { size?: number }) {
  const colors = useColors();
  const s = size;
  return (
    <Svg width={s} height={s} viewBox="0 0 140 140">
      <Circle cx="70" cy="70" r="70" fill={colors.primary} />
      <Path
        d="M 38 46 L 102 46 Q 108 46 108 52 L 108 88 Q 108 94 102 94 L 58 94 L 44 105 L 54 94 L 38 94 Q 32 94 32 88 L 32 52 Q 32 46 38 46 Z"
        fill="#FFFFFF"
      />
      <Line x1="46" y1="72" x2="90" y2="72" stroke={colors.primary} strokeWidth="3" strokeLinecap="round" />
      <Line x1="46" y1="81" x2="78" y2="81" stroke={colors.primary} strokeWidth="3" strokeLinecap="round" />
    </Svg>
  );
}

export function BrandLockup({
  markSize = 72,
  stacked = false,
}: {
  markSize?: number;
  stacked?: boolean;
}) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={[styles.row, stacked && styles.stacked]}>
      <ChappMark size={markSize} />
      <Text style={[styles.name, stacked && { fontSize: 30, marginTop: 10 }]}>chapp</Text>
    </View>
  );
}

function makeStyles(c: ColorTokens) {
  return StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  stacked: {
    flexDirection: 'column',
    alignItems: 'center',
    gap: 0,
  },
  name: {
    fontWeight: '800',
    fontSize: 26,
    color: c.primary,
    letterSpacing: -0.8,
    textTransform: 'lowercase',
  },
});
}
