import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Animated, StyleSheet, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { radius, spacing, type ColorTokens } from '../theme';
import { useColors, useTheme, useThemedStyles } from '../ThemeContext';

export type ToastTone = 'info' | 'success' | 'danger';

type ToastItem = {
  id: number;
  title: string;
  body?: string;
  tone: ToastTone;
};

type ToastContextValue = {
  showToast: (title: string, body?: string, tone?: ToastTone) => void;
};

const ToastContext = createContext<ToastContextValue | null>(null);

let nextId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [queue, setQueue] = useState<ToastItem[]>([]);
  const insets = useSafeAreaInsets();
  const styles = useThemedStyles(makeToastStyles);

  const showToast = useCallback((title: string, body?: string, tone: ToastTone = 'info') => {
    const id = nextId++;
    setQueue(prev => {
      const withoutDup = prev.filter(t => t.title !== title || t.body !== body);
      return [...withoutDup.slice(-2), { id, title, body, tone }];
    });
  }, []);

  const dismiss = useCallback((id: number) => {
    setQueue(prev => prev.filter(t => t.id !== id));
  }, []);

  const value = useMemo(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <View pointerEvents="box-none" style={[styles.host, { top: insets.top + spacing.sm }]}>
        {queue.map(item => (
          <ToastBanner key={item.id} item={item} onDone={() => dismiss(item.id)} />
        ))}
      </View>
    </ToastContext.Provider>
  );
}

function ToastBanner({ item, onDone }: { item: ToastItem; onDone: () => void }) {
  const colors = useColors();
  const { shadow } = useTheme();
  const styles = useThemedStyles(makeToastStyles);
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(-10)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.spring(opacity, { toValue: 1, useNativeDriver: true, speed: 18, bounciness: 4 }),
      Animated.spring(translateY, { toValue: 0, useNativeDriver: true, speed: 18, bounciness: 4 }),
    ]).start();

    const hide = setTimeout(() => {
      Animated.parallel([
        Animated.timing(opacity, { toValue: 0, duration: 220, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: -8, duration: 220, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished) onDone();
      });
    }, 3400);

    return () => clearTimeout(hide);
  }, [item.id, onDone, opacity, translateY]);

  const accent =
    item.tone === 'danger' ? colors.danger : item.tone === 'success' ? colors.success : colors.primary;

  return (
    <Animated.View
      style={[styles.toast, shadow.floating, { opacity, transform: [{ translateY }] }]}>
      <View style={[styles.accent, { backgroundColor: accent }]} />
      <View style={styles.copy}>
        <Text style={styles.title} numberOfLines={2}>
          {item.title}
        </Text>
        {item.body ? (
          <Text style={styles.body} numberOfLines={3}>
            {item.body}
          </Text>
        ) : null}
      </View>
    </Animated.View>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

function makeToastStyles(c: ColorTokens) {
  return {
    host: {
      position: 'absolute' as const,
      left: spacing.lg,
      right: spacing.lg,
      zIndex: 1000,
      gap: spacing.sm,
    },
    toast: {
      flexDirection: 'row' as const,
      overflow: 'hidden' as const,
      borderRadius: radius.lg,
      backgroundColor: c.surface,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      minHeight: 56,
    },
    accent: {
      width: 4,
    },
    copy: {
      flex: 1,
      paddingHorizontal: spacing.lg,
      paddingVertical: spacing.md,
    },
    title: {
      color: c.textPrimary,
      fontSize: 14.5,
      fontWeight: '700' as const,
      letterSpacing: -0.2,
    },
    body: {
      marginTop: 3,
      color: c.textSecondary,
      fontSize: 13,
      lineHeight: 18,
    },
  };
}
