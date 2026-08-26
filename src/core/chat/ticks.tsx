import React from 'react';
import Svg, { Path } from 'react-native-svg';
import type { MessageStatus } from '../api/endpoints';
import { useColors, useTheme } from '../../ThemeContext';
import { useHideReadReceipts } from '../privacy';

/** WhatsApp seen blue — readable on purple sent bubbles and both themes. */
export const SEEN_TICK_BLUE = '#53BDEB';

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

function displayStatus(
  status: MessageStatus | undefined,
  hideReadReceipts: boolean
): MessageStatus | undefined {
  if (hideReadReceipts && status === 'seen') return 'delivered';
  return status;
}

/** Straight solid check, drawn in the original 16×15 WhatsApp tick box. */
function StraightCheck({ color, x = 0 }: { color: string; x?: number }) {
  return (
    <Path
      d={`M${1.65 + x} 8.15 L${4.7 + x} 11.4 L${11.45 + x} 3.55`}
      stroke={color}
      strokeWidth={1.45}
      strokeLinecap="butt"
      strokeLinejoin="miter"
      strokeMiterlimit={8}
      fill="none"
    />
  );
}

function WhatsAppTicks({
  double,
  color,
  size,
}: {
  double: boolean;
  color: string;
  size: number;
}) {
  if (double) {
    return (
      <Svg width={size * (16 / 15)} height={size} viewBox="0 0 16 15">
        <StraightCheck color={color} />
        <StraightCheck color={color} x={3.8} />
      </Svg>
    );
  }
  return (
    <Svg width={size * (12 / 15)} height={size} viewBox="0 0 12 15">
      <StraightCheck color={color} />
    </Svg>
  );
}

export function tickColor(
  status: MessageStatus | undefined,
  mine: boolean,
  pending?: boolean
): string {
  if (!mine) return '#98A0B3';
  if (pending) return '#98A0B3';
  if (status === 'seen') return SEEN_TICK_BLUE;
  return '#98A0B3';
}

export function listTickColor(status: MessageStatus | undefined, pending?: boolean): string {
  return tickColor(status, true, pending);
}

export function ReceiptTicks({
  status,
  pending,
  failed,
  size = 13,
  onDark,
}: {
  status?: MessageStatus;
  pending?: boolean;
  failed?: boolean;
  size?: number;
  onDark?: boolean;
}) {
  const colors = useColors();
  const { isDark } = useTheme();
  const hideReadReceipts = useHideReadReceipts();
  const shown = displayStatus(status, hideReadReceipts);
  let color = colors.textMuted;
  if (failed) {
    color = colors.danger;
  } else if (shown === 'seen') {
    color = SEEN_TICK_BLUE;
  } else if (onDark) {
    color = 'rgba(255,255,255,0.72)';
  } else if (isDark) {
    color = '#8696A0';
  }
  if (failed) return null;
  const double = !(pending || !shown || shown === 'sent');
  return <WhatsAppTicks double={double} color={color} size={size} />;
}
