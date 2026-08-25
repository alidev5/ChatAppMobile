import React, { createContext, useContext, useMemo } from 'react';
import { StyleSheet } from 'react-native';
import { lightColors, makeShadow, makeTypography, type ColorTokens } from './theme';

export type ThemeContextValue = {
  mode: 'light';
  isDark: false;
  colors: ColorTokens;
  typography: ReturnType<typeof makeTypography>;
  shadow: ReturnType<typeof makeShadow>;
  setDark: (dark: boolean) => void;
};

const lightValue: ThemeContextValue = {
  mode: 'light',
  isDark: false,
  colors: lightColors,
  typography: makeTypography(lightColors),
  shadow: makeShadow(false),
  setDark: () => {},
};

export const ThemeContext = createContext<ThemeContextValue>(lightValue);

/** Kept so leftover Stitch screens still compile. Always light — dark mode was after the 2:08 AM baseline. */
export function ThemeProvider({ children }: { children: React.ReactNode }) {
  return <ThemeContext.Provider value={lightValue}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  return useContext(ThemeContext) || lightValue;
}

export function useColors(): ColorTokens {
  return useTheme().colors;
}

export function useThemedStyles(factory: (c: ColorTokens) => Record<string, object>) {
  const { colors } = useTheme();
  return useMemo(() => StyleSheet.create(factory(colors) as any), [colors, factory]);
}
