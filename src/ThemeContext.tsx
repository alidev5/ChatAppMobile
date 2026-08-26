import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';
import { darkColors, lightColors, makeShadow, makeTypography, type ColorTokens } from './theme';
import { loadThemeMode, saveThemeMode, type ThemeMode } from './core/storage';

export type ThemeContextValue = {
  mode: ThemeMode;
  isDark: boolean;
  colors: ColorTokens;
  typography: ReturnType<typeof makeTypography>;
  shadow: ReturnType<typeof makeShadow>;
  setDark: (dark: boolean) => void;
};

export const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const [mode, setMode] = useState<ThemeMode>('light');

  useEffect(() => {
    loadThemeMode()
      .then(saved => {
        if (saved) setMode(saved);
      })
      .catch(() => {});
  }, []);

  const setDark = useCallback((dark: boolean) => {
    const next: ThemeMode = dark ? 'dark' : 'light';
    setMode(next);
    saveThemeMode(next).catch(() => {});
  }, []);

  const value = useMemo<ThemeContextValue>(() => {
    const isDark = mode === 'dark';
    const palette = isDark ? darkColors : lightColors;
    return {
      mode,
      isDark,
      colors: palette,
      typography: makeTypography(palette),
      shadow: makeShadow(isDark),
      setDark,
    };
  }, [mode, setDark]);

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme must be used within ThemeProvider');
  return ctx;
}

export function useColors(): ColorTokens {
  return useTheme().colors;
}

export function useThemedStyles(factory: (c: ColorTokens) => Record<string, object>) {
  const { colors } = useTheme();
  return useMemo(() => StyleSheet.create(factory(colors) as any), [colors, factory]);
}
