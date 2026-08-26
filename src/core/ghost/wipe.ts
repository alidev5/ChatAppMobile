import { deleteGhostKey } from './keys';
import { removeLocalGhostRoom, wipeAllExpiredLocal } from './local';
import { destroyGhostCache } from './cache';

export async function destroyGhostLocal(roomId: string): Promise<void> {
  await destroyGhostCache(roomId);
  await deleteGhostKey(roomId);
  await removeLocalGhostRoom(roomId);
}

export async function sweepExpiredGhostLocal(): Promise<void> {
  const gone = await wipeAllExpiredLocal();
  await Promise.all(gone.map(id => destroyGhostLocal(id)));
}

export const GHOST_DURATIONS: { label: string; ms: number }[] = [
  { label: '5 min', ms: 5 * 60 * 1000 },
  { label: '10 min', ms: 10 * 60 * 1000 },
  { label: '30 min', ms: 30 * 60 * 1000 },
  { label: '1 hour', ms: 60 * 60 * 1000 },
  { label: '6 hours', ms: 6 * 60 * 60 * 1000 },
  { label: '1 day', ms: 24 * 60 * 60 * 1000 },
  { label: '2 days', ms: 2 * 24 * 60 * 60 * 1000 },
  { label: '5 days', ms: 5 * 24 * 60 * 60 * 1000 },
];

function pad(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** Live countdown: 5:07, 1:05:07, or 2d 03:12:08 */
export function ghostTimeLeft(expiresAt: string): string {
  const ms = new Date(expiresAt).getTime() - Date.now();
  if (ms <= 0) return 'Expired';
  const total = Math.floor(ms / 1000);
  const d = Math.floor(total / 86400);
  const h = Math.floor((total % 86400) / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (d > 0) return `${d}d ${pad(h)}:${pad(m)}:${pad(s)}`;
  if (h > 0) return `${h}:${pad(m)}:${pad(s)}`;
  return `${m}:${pad(s)}`;
}

export function customDurationMs(hours: number, minutes: number): number {
  const h = Math.max(0, Math.floor(hours));
  const min = Math.max(0, Math.floor(minutes));
  return h * 3600000 + min * 60000;
}
