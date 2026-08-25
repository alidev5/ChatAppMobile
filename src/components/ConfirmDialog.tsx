import React from 'react';
import { ActivityIndicator, Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { Ban } from 'lucide-react-native';
import { CloseIcon } from './icons';
import { radius, spacing, type ColorTokens } from '../theme';
import { useColors, useThemedStyles } from '../ThemeContext';

export type ConfirmAction = {
  label: string;
  onPress: () => void;
  danger?: boolean;
  loading?: boolean;
};

export function ConfirmDialog({
  visible,
  title,
  body,
  onClose,
  confirm,
  secondary,
  layout = 'row',
  icon,
}: {
  visible: boolean;
  title: string;
  body?: string;
  cancelLabel?: string;
  onClose: () => void;
  confirm: ConfirmAction;
  secondary?: ConfirmAction;
  layout?: 'row' | 'stack';
  icon?: 'block';
}) {
  const stacked = layout === 'stack';
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        <View style={[styles.card, stacked && styles.cardStacked]}>
          <View style={styles.topRow}>
            <View style={{ flex: 1 }}>
              {icon === 'block' ? (
                <View style={styles.iconWrap}>
                  <Ban color={colors.danger} size={26} strokeWidth={2.1} />
                </View>
              ) : null}
              <Text style={[styles.title, stacked && styles.titleCenter]}>{title}</Text>
            </View>
            <Pressable onPress={onClose} hitSlop={12} style={styles.closeBtn}>
              <CloseIcon color={colors.textSecondary} size={18} />
            </Pressable>
          </View>
          {body ? <Text style={[styles.body, stacked && styles.bodyCenter]}>{body}</Text> : null}
          <View style={[styles.actions, stacked && styles.actionsStack]}>
            {secondary ? (
              <Pressable
                onPress={secondary.onPress}
                disabled={secondary.loading}
                style={[
                  styles.btn,
                  stacked && styles.btnFull,
                  secondary.danger ? styles.btnDanger : styles.btnSoft,
                ]}>
                {secondary.loading ? (
                  <ActivityIndicator color={secondary.danger ? '#fff' : colors.primary} size="small" />
                ) : (
                  <Text
                    style={secondary.danger ? styles.btnPrimaryText : styles.btnSoftText}
                    numberOfLines={1}>
                    {secondary.label}
                  </Text>
                )}
              </Pressable>
            ) : null}
            <Pressable
              onPress={confirm.onPress}
              disabled={confirm.loading}
              style={[
                styles.btn,
                stacked && styles.btnFull,
                confirm.danger ? styles.btnDanger : styles.btnPrimary,
              ]}>
              {confirm.loading ? (
                <ActivityIndicator color="#fff" size="small" />
              ) : (
                <Text style={styles.btnPrimaryText} numberOfLines={1}>
                  {confirm.label}
                </Text>
              )}
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

function makeStyles(c: ColorTokens) {
  return {
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(16,24,40,0.45)',
    justifyContent: 'center',
    padding: spacing.xl,
  },
  card: {
    backgroundColor: c.surface,
    borderRadius: radius.xl,
    padding: spacing.xl,
    paddingTop: spacing.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: c.border,
  },
  cardStacked: {
    maxWidth: 340,
    alignSelf: 'center',
    width: '100%',
  },
  topRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: c.surfaceLow,
    alignItems: 'center',
    justifyContent: 'center',
  },
  iconWrap: {
    width: 48,
    height: 48,
    borderRadius: 24,
    backgroundColor: c.dangerSoft,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: spacing.md,
  },
  title: {
    fontSize: 18,
    fontWeight: '700',
    color: c.textPrimary,
    letterSpacing: -0.3,
    paddingRight: 8,
  },
  titleCenter: {
    textAlign: 'left',
  },
  body: {
    marginTop: spacing.sm,
    fontSize: 15,
    lineHeight: 22,
    color: c.textSecondary,
  },
  bodyCenter: {
    textAlign: 'left',
  },
  actions: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    flexWrap: 'wrap',
    gap: spacing.sm,
    marginTop: spacing.xl,
  },
  actionsStack: {
    flexDirection: 'column',
    width: '100%',
  },
  btn: {
    minHeight: 48,
    paddingHorizontal: 18,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnFull: {
    width: '100%',
  },
  btnSoft: {
    backgroundColor: c.primarySoft,
  },
  btnSoftText: {
    fontWeight: '700',
    color: c.primary,
    fontSize: 15,
  },
  btnPrimary: {
    backgroundColor: c.primary,
  },
  btnDanger: {
    backgroundColor: c.danger,
  },
  btnPrimaryText: {
    fontWeight: '700',
    color: '#fff',
    fontSize: 15,
  },
  };
}
