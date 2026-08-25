import React from 'react';
import { Check, CheckCheck } from 'lucide-react-native';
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
  size = 15,
}: {
  status?: MessageStatus;
  pending?: boolean;
  failed?: boolean;
  size?: number;
}) {
  const color = failed ? colors.danger : tickColor(status, true, pending);
  if (failed) return null;
  if (pending || !status || status === 'sent') {
    return <Check color={color} size={size} strokeWidth={2.4} />;
  }
  return <CheckCheck color={color} size={size} strokeWidth={2.4} />;
}
