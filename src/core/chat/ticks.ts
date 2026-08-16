import type { MessageStatus } from '../api/endpoints';

export function statusTicks(
  status: MessageStatus | undefined,
  pending?: boolean,
  failed?: boolean
): string {
  if (failed || pending) return '';
  if (status === 'seen' || status === 'delivered') return '✓✓';
  return '✓';
}

export function tickColor(status: MessageStatus | undefined, mine: boolean): string {
  if (!mine) return '#98A1B2';
  if (status === 'seen') return '#53BDEB';
  return mine ? 'rgba(255,255,255,0.75)' : '#98A1B2';
}

export function listTickColor(status: MessageStatus | undefined): string {
  if (status === 'seen') return '#53BDEB';
  return '#98A1B2';
}
