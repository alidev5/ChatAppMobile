import React from 'react';
import { Image, StyleSheet, Text, View } from 'react-native';
import { colors } from '../theme';

const logo = require('../assets/chapp-logo.png');

export function BrandMark({
  size = 44,
  showName = true,
  nameColor = colors.textPrimary,
}: {
  size?: number;
  showName?: boolean;
  nameColor?: string;
}) {
  return (
    <View style={styles.row}>
      <Image source={logo} style={{ width: size, height: size, borderRadius: size * 0.28 }} />
      {showName ? (
        <Text style={[styles.name, { color: nameColor, fontSize: Math.round(size * 0.5) }]}>chapp</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  name: {
    fontWeight: '800',
    letterSpacing: -0.8,
  },
});
