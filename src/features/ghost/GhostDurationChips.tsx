import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { GHOST_DURATIONS, customDurationMs } from '../../core/ghost/wipe';
import { radius, spacing } from '../../theme';
import { G, GhostButton, GhostSheetHandle } from './ghostTheme';

function formatCustom(ms: number): string {
  const total = Math.floor(ms / 60000);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m} min`;
}

export function GhostDurationChips({
  valueMs,
  onChange,
}: {
  valueMs: number;
  onChange: (ms: number) => void;
}) {
  const [customOpen, setCustomOpen] = useState(false);
  const [hours, setHours] = useState('0');
  const [minutes, setMinutes] = useState('15');
  const customMs = customDurationMs(Number(hours) || 0, Number(minutes) || 0);
  const isPreset = GHOST_DURATIONS.some(d => d.ms === valueMs);

  return (
    <View>
      <View style={styles.group}>
        {GHOST_DURATIONS.map((d, i) => {
          const on = valueMs === d.ms;
          return (
            <Pressable
              key={d.ms}
              onPress={() => onChange(d.ms)}
              style={[styles.row, i > 0 && styles.rowBorder]}>
              <Text style={[styles.rowLabel, on && styles.rowLabelOn]}>{d.label}</Text>
              <View style={[styles.radio, on && styles.radioOn]}>
                {on ? <View style={styles.radioDot} /> : null}
              </View>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => setCustomOpen(true)}
          style={[styles.row, styles.rowBorder]}>
          <Text style={[styles.rowLabel, !isPreset && styles.rowLabelOn]}>
            {!isPreset ? formatCustom(valueMs) : 'Custom'}
          </Text>
          <Text style={styles.chevron}>›</Text>
        </Pressable>
      </View>

      <Modal visible={customOpen} transparent animationType="fade" onRequestClose={() => setCustomOpen(false)}>
        <View style={styles.sheetBg}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setCustomOpen(false)} />
          <View style={styles.sheet}>
            <GhostSheetHandle />
            <Text style={styles.sheetTitle}>Duration</Text>
            <Text style={styles.sheetHint}>Minimum one minute. Maximum seven days from the start.</Text>
            <View style={styles.customRow}>
              <View style={styles.customField}>
                <Text style={styles.customLabel}>Hours</Text>
                <TextInput
                  value={hours}
                  onChangeText={t => setHours(t.replace(/\D/g, '').slice(0, 3))}
                  keyboardType="number-pad"
                  keyboardAppearance="dark"
                  style={styles.customInput}
                  placeholder="0"
                  placeholderTextColor={G.mute}
                />
              </View>
              <View style={styles.customField}>
                <Text style={styles.customLabel}>Minutes</Text>
                <TextInput
                  value={minutes}
                  onChangeText={t => setMinutes(t.replace(/\D/g, '').slice(0, 2))}
                  keyboardType="number-pad"
                  keyboardAppearance="dark"
                  style={styles.customInput}
                  placeholder="15"
                  placeholderTextColor={G.mute}
                />
              </View>
            </View>
            <GhostButton
              title="Apply"
              onPress={() => {
                const ms = Math.min(Math.max(customMs, 60 * 1000), 7 * 24 * 60 * 60 * 1000);
                onChange(ms);
                setCustomOpen(false);
              }}
              style={{ marginTop: spacing.xl }}
            />
          </View>
        </View>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  group: {
    backgroundColor: G.surface,
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: G.border,
    overflow: 'hidden',
  },
  row: {
    minHeight: 52,
    paddingHorizontal: spacing.lg,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowBorder: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: G.border,
  },
  rowLabel: { fontSize: 16, fontWeight: '400', color: G.text, letterSpacing: -0.2 },
  rowLabelOn: { fontWeight: '600' },
  radio: {
    width: 20,
    height: 20,
    borderRadius: 10,
    borderWidth: 1.5,
    borderColor: G.borderStrong,
    alignItems: 'center',
    justifyContent: 'center',
  },
  radioOn: { borderColor: G.accent },
  radioDot: { width: 10, height: 10, borderRadius: 5, backgroundColor: G.accent },
  chevron: { color: G.mute, fontSize: 22, fontWeight: '300' },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: G.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: 28,
  },
  sheetTitle: { color: G.text, fontSize: 20, fontWeight: '700', letterSpacing: -0.4 },
  sheetHint: { color: G.secondary, marginTop: 8, marginBottom: 20, fontSize: 14, lineHeight: 20 },
  customRow: { flexDirection: 'row', gap: 12 },
  customField: { flex: 1 },
  customLabel: { color: G.secondary, fontSize: 13, fontWeight: '600', marginBottom: 6 },
  customInput: {
    height: 52,
    backgroundColor: G.bg,
    borderRadius: radius.lg,
    borderWidth: 1,
    borderColor: G.border,
    color: G.text,
    fontSize: 16,
    fontWeight: '500',
    paddingHorizontal: 14,
  },
});
