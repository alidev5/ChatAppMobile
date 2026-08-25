import React from 'react';
import Svg, { Path } from 'react-native-svg';
import type { MessageStatus } from '../api/endpoints';
import { useColors, useTheme } from '../../ThemeContext';
import { useHideReadReceipts } from '../privacy';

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

export function ReceiptTicks({
  status,
  pending,
  failed,
  size = 15,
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
  const seenBlue = '#53BDEB';
  let color = colors.textMuted;
  if (failed) {
    color = colors.danger;
  } else if (shown === 'seen') {
    color = seenBlue;
  } else if (onDark) {
    color = 'rgba(255,255,255,0.72)';
  } else if (isDark) {
    color = '#8696A0';
  }
  if (failed) return null;
  const double = !(pending || !shown || shown === 'sent');
  return <WhatsAppTicks double={double} color={color} size={size} />;
}
