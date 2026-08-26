import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { GHOST_DURATIONS, customDurationMs } from '../../core/ghost/wipe';
import { G } from './ghostTheme';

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
  const customOn = !GHOST_DURATIONS.some(d => d.ms === valueMs);

  return (
    <View>
      <View style={styles.chips}>
        {GHOST_DURATIONS.map(d => (
          <Pressable
            key={d.ms}
            onPress={() => onChange(d.ms)}
            style={[styles.chip, valueMs === d.ms && styles.chipOn]}>
            <Text style={[styles.chipText, valueMs === d.ms && styles.chipTextOn]}>{d.label}</Text>
          </Pressable>
        ))}
        <Pressable
          onPress={() => setCustomOpen(true)}
          style={[styles.chip, customOn && styles.chipOn]}>
          <Text style={[styles.chipText, customOn && styles.chipTextOn]}>
            {customOn ? formatCustom(valueMs) : 'Custom'}
          </Text>
        </Pressable>
      </View>
      <Modal visible={customOpen} transparent animationType="fade" onRequestClose={() => setCustomOpen(false)}>
        <View style={styles.sheetBg}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setCustomOpen(false)} />
          <View style={styles.sheet}>
            <Text style={styles.sheetTitle}>Your time</Text>
            <Text style={styles.sheetHint}>Hours and minutes. Minimum 1 minute, maximum 7 days.</Text>
            <View style={styles.customRow}>
              <View style={styles.customField}>
                <Text style={styles.customLabel}>Hours</Text>
                <TextInput
                  value={hours}
                  onChangeText={t => setHours(t.replace(/\D/g, '').slice(0, 3))}
                  keyboardType="number-pad"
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
                  style={styles.customInput}
                  placeholder="15"
                  placeholderTextColor={G.mute}
                />
              </View>
            </View>
            <Pressable
              onPress={() => {
                const ms = Math.min(Math.max(customMs, 60 * 1000), 7 * 24 * 60 * 60 * 1000);
                onChange(ms);
                setCustomOpen(false);
              }}
              style={styles.addBtn}>
              <Text style={styles.addBtnText}>Use this time</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </View>
  );
}

function formatCustom(ms: number): string {
  const total = Math.floor(ms / 60000);
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h && m) return `${h}h ${m}m`;
  if (h) return `${h}h`;
  return `${m}m`;
}

const styles = StyleSheet.create({
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: {
    borderRadius: 20,
    paddingHorizontal: 12,
    paddingVertical: 8,
    backgroundColor: G.card,
    borderWidth: 1,
    borderColor: G.line,
  },
  chipOn: { backgroundColor: G.accentSoft, borderColor: G.accent },
  chipText: { color: G.mute, fontWeight: '600', fontSize: 13 },
  chipTextOn: { color: G.accent },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: G.card,
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 20,
  },
  sheetTitle: { color: G.text, fontSize: 18, fontWeight: '700' },
  sheetHint: { color: G.mute, marginTop: 8, marginBottom: 16, lineHeight: 20 },
  customRow: { flexDirection: 'row', gap: 12 },
  customField: { flex: 1 },
  customLabel: { color: G.mute, fontSize: 12, fontWeight: '700', marginBottom: 6 },
  customInput: {
    backgroundColor: G.bg,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: G.line,
    color: G.text,
    fontSize: 22,
    fontWeight: '700',
    paddingHorizontal: 14,
    paddingVertical: 12,
  },
  addBtn: {
    marginTop: 18,
    backgroundColor: G.accent,
    borderRadius: 14,
    paddingVertical: 14,
    alignItems: 'center',
  },
  addBtnText: { color: G.bg, fontWeight: '800', fontSize: 16 },
});
