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
import { colors, radius, shadow, spacing } from '../theme';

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

  const showToast = useCallback((title: string, body?: string, tone: ToastTone = 'info') => {
    const id = nextId++;
    setQueue((prev) => {
      const withoutDup = prev.filter((t) => t.title !== title || t.body !== body);
      return [...withoutDup.slice(-2), { id, title, body, tone }];
    });
  }, []);

  const dismiss = useCallback((id: number) => {
    setQueue((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const value = useMemo(() => ({ showToast }), [showToast]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <View pointerEvents="box-none" style={[styles.host, { top: insets.top + spacing.sm }]}>
        {queue.map((item) => (
          <ToastBanner key={item.id} item={item} onDone={() => dismiss(item.id)} />
        ))}
      </View>
    </ToastContext.Provider>
  );
}

function ToastBanner({ item, onDone }: { item: ToastItem; onDone: () => void }) {
  const opacity = useRef(new Animated.Value(0)).current;
  const translateY = useRef(new Animated.Value(-12)).current;

  useEffect(() => {
    Animated.parallel([
      Animated.timing(opacity, { toValue: 1, duration: 180, useNativeDriver: true }),
      Animated.timing(translateY, { toValue: 0, duration: 180, useNativeDriver: true }),
    ]).start();

    const hide = setTimeout(() => {
      Animated.parallel([
        Animated.timing(opacity, { toValue: 0, duration: 200, useNativeDriver: true }),
        Animated.timing(translateY, { toValue: -8, duration: 200, useNativeDriver: true }),
      ]).start(({ finished }) => {
        if (finished) onDone();
      });
    }, 3200);

    return () => clearTimeout(hide);
  }, [item.id, onDone, opacity, translateY]);

  const toneStyle =
    item.tone === 'danger'
      ? styles.danger
      : item.tone === 'success'
        ? styles.success
        : styles.info;

  return (
    <Animated.View style={[styles.toast, toneStyle, shadow.card, { opacity, transform: [{ translateY }] }]}>
      <Text style={styles.title} numberOfLines={2}>
        {item.title}
      </Text>
      {item.body ? (
        <Text style={styles.body} numberOfLines={3}>
          {item.body}
        </Text>
      ) : null}
    </Animated.View>
  );
}

export function useToast() {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within ToastProvider');
  return ctx;
}

const styles = StyleSheet.create({
  host: {
    position: 'absolute',
    left: spacing.lg,
    right: spacing.lg,
    zIndex: 1000,
    gap: spacing.sm,
  },
  toast: {
    borderRadius: radius.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderWidth: 1,
  },
  info: {
    backgroundColor: colors.surface,
    borderColor: colors.border,
  },
  success: {
    backgroundColor: colors.successSoft,
    borderColor: '#BBF7D0',
  },
  danger: {
    backgroundColor: colors.dangerSoft,
    borderColor: '#FECACA',
  },
  title: {
    color: colors.textPrimary,
    fontSize: 14,
    fontWeight: '700',
  },
  body: {
    marginTop: 2,
    color: colors.textSecondary,
    fontSize: 13,
    lineHeight: 18,
  },
});
