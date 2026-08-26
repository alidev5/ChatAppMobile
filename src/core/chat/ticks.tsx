import React from 'react';
import { Text } from 'react-native';
import type { MessageStatus } from '../api/endpoints';
import { colors } from '../../theme';

export function statusTicks(
  status: MessageStatus | undefined,
  pending?: boolean,
  failed?: boolean
): string {
  if (failed) return '!';
  if (pending) return '◷';
  if (status === 'seen' || status === 'delivered') return '✓✓';
  return '✓';
}

/** Grey until the other person reads it; purple (Stitch) after seen. */
export function tickColor(
  status: MessageStatus | undefined,
  mine: boolean,
  pending?: boolean
): string {
  if (!mine) return colors.textMuted;
  if (pending) return colors.textMuted;
  if (status === 'seen') return colors.primary;
  return colors.textMuted;
}

export function listTickColor(status: MessageStatus | undefined, pending?: boolean): string {
  return tickColor(status, true, pending);
}

export function ReceiptTicks({
  status,
  pending,
  failed,
  size = 13,
  light = false,
}: {
  status?: MessageStatus;
  pending?: boolean;
  failed?: boolean;
  size?: number;
  light?: boolean;
}) {
  if (failed) return null;
  const color = light
    ? status === 'seen'
      ? '#FFFFFF'
      : 'rgba(255,255,255,0.82)'
    : tickColor(status, true, pending);
  const mark = pending || !status || status === 'sent' ? '✓' : '✓✓';
  return (
    <Text
      style={{
        color,
        fontSize: size,
        fontWeight: '700',
        letterSpacing: -1.2,
        lineHeight: size + 2,
        includeFontPadding: false,
      }}>
      {mark}
    </Text>
  );
}
