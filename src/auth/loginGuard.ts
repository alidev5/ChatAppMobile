export const LOGIN_MAX_ATTEMPTS = 5;
export const LOGIN_LOCK_SECONDS = 15 * 60;

export type ParsedLoginError = {
  message: string;
  locked: boolean;
  retryAfter: number;
  attemptsLeft: number | null;
  maxAttempts: number;
};

export function formatMmSs(total: number): string {
  const safe = Math.max(0, Math.floor(total));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function parseLoginError(error: unknown): ParsedLoginError {
  const err = error as {
    message?: string;
    status?: number;
    retryAfter?: number;
    attemptsLeft?: number;
    maxAttempts?: number;
    locked?: boolean;
  };
  const raw = (err.message || 'Something went wrong').trim();
  const retryAfter = typeof err.retryAfter === 'number' && err.retryAfter > 0 ? err.retryAfter : 0;
  const locked =
    !!err.locked || err.status === 429 || retryAfter > 90 || /too many failed/i.test(raw);

  let attemptsLeft = typeof err.attemptsLeft === 'number' ? err.attemptsLeft : null;
  if (attemptsLeft == null) {
    const match = raw.match(/(\d+)\s+attempts? left/i);
    if (match) attemptsLeft = Number(match[1]);
  }

  return {
    message: locked ? 'Too many failed attempts.' : raw.replace(/\s+\d+\s+attempts? left.*$/i, '').trim() || raw,
    locked,
    retryAfter: locked ? retryAfter || LOGIN_LOCK_SECONDS : 0,
    attemptsLeft: locked ? 0 : attemptsLeft,
    maxAttempts: err.maxAttempts || LOGIN_MAX_ATTEMPTS,
  };
}

export function lockSecondsLeft(lockEndsAt: number | null): number {
  if (!lockEndsAt) return 0;
  return Math.max(0, Math.ceil((lockEndsAt - Date.now()) / 1000));
}
