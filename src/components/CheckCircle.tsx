import React from 'react';
import { View } from 'react-native';
import { Check } from 'lucide-react-native';
import { useColors } from '../ThemeContext';

export function CheckCircle({ checked, size = 22 }: { checked: boolean; size?: number }) {
  const colors = useColors();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        borderWidth: checked ? 0 : 1.75,
        borderColor: colors.borderStrong,
        backgroundColor: checked ? colors.primary : 'transparent',
        alignItems: 'center',
        justifyContent: 'center',
      }}>
      {checked ? <Check color="#fff" size={size * 0.68} strokeWidth={3} /> : null}
    </View>
  );
}
