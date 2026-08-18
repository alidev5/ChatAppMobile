import type { MessageStatus } from '../api/endpoints';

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

export function tickColor(status: MessageStatus | undefined, mine: boolean, pending?: boolean): string {
  if (!mine) return '#98A1B2';
  if (pending) return '#98A1B2';
  if (status === 'seen') return '#53BDEB';
  return 'rgba(255,255,255,0.75)';
}

export function listTickColor(status: MessageStatus | undefined, pending?: boolean): string {
  if (pending) return '#98A1B2';
  if (status === 'seen') return '#53BDEB';
  return '#98A1B2';
}
