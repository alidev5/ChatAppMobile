import { NativeModules } from 'react-native';
import { API_URL } from './config';
import { loadSession, saveSession, clearSession } from '../storage';

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

type ForceLogoutListener = (reason?: string) => void;
export type RefreshOutcome = 'ok' | 'rejected' | 'unavailable';

let accessToken: string | null = null;
let refreshToken: string | null = null;
let onForceLogout: ForceLogoutListener | null = null;
let onTokensRefreshed: ((access: string) => void) | null = null;
let forceLogoutInFlight = false;
let lastRefreshRejectReason = 'Session expired';

function syncPushAuth(access: string | null) {
  try {
    const native = NativeModules.LocalPush as {
      setPushAuth?: (apiUrl: string, accessToken: string) => void;
      clearPushAuth?: () => void;
    } | undefined;
    if (access) native?.setPushAuth?.(API_URL, access);
    else native?.clearPushAuth?.();
  } catch {
    // Native module missing in tests / before Android is ready.
  }
}

export function setTokens(access: string | null, refresh: string | null) {
  accessToken = access;
  refreshToken = refresh;
  if (access && refresh) {
    forceLogoutInFlight = false;
  } else {
    forceLogoutInFlight = true;
  }
  syncPushAuth(access);
}

export function getAccessToken() {
  return accessToken;
}

export function hasSessionTokens() {
  return !!(accessToken || refreshToken);
}

export function setForceLogoutHandler(fn: ForceLogoutListener) {
  onForceLogout = fn;
}

export function setTokensRefreshedHandler(fn: (access: string) => void) {
  onTokensRefreshed = fn;
}

let refreshPromise: Promise<RefreshOutcome> | null = null;

/** Admin revoke / device revoke / deactivated account — do not try to refresh. */
function isHardSessionKill(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('device session revoked') ||
    m.includes('device not approved') ||
    m.includes('account unavailable') ||
    m.includes('refresh token revoked') ||
    m.includes('session revoked')
  );
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const json = await res.clone().json();
    if (json && typeof json.error === 'string') return json.error;
  } catch {
    // ignore
  }
  return `Unauthorized (${res.status})`;
}

/** Rotate tokens via /auth/refresh. Deduplicates concurrent calls. */
export async function tryRefreshTokens(): Promise<RefreshOutcome> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    if (!refreshToken) return 'unavailable';
    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (res.status === 401 || res.status === 403) {
        lastRefreshRejectReason = await readErrorMessage(res);
        return 'rejected';
      }
      if (!res.ok) return 'unavailable';
      const json = await res.json();
      accessToken = json.accessToken;
      refreshToken = json.refreshToken;
      syncPushAuth(accessToken);
      const stored = await loadSession();
      if (stored) {
        await saveSession({
          ...stored,
          accessToken: json.accessToken,
          refreshToken: json.refreshToken,
        });
      }
      if (onTokensRefreshed && accessToken) onTokensRefreshed(accessToken);
      return 'ok';
    } catch {
      return 'unavailable';
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

function jwtExpiryMs(token: string | null): number | null {
  if (!token) return null;
  try {
    const part = token.split('.')[1];
    if (!part) return null;
    const padded = part.replace(/-/g, '+').replace(/_/g, '/');
    const json = JSON.parse(globalThis.atob(padded));
    return typeof json.exp === 'number' ? json.exp * 1000 : null;
  } catch {
    return null;
  }
}

/** Refresh a couple of minutes before the access JWT dies so the socket stays up. */
export async function refreshIfExpiringSoon(skewMs = 180_000): Promise<void> {
  const exp = jwtExpiryMs(accessToken);
  if (!exp || exp - Date.now() > skewMs) return;
  await tryRefreshTokens();
}

/** Clear local auth and notify the session layer (login screen). Safe to call repeatedly. */
export async function triggerForceLogout(reason?: string) {
  if (forceLogoutInFlight) return;
  forceLogoutInFlight = true;
  accessToken = null;
  refreshToken = null;
  try {
    if (onForceLogout) onForceLogout(reason);
    await clearSession();
  } catch {
    // local clear is best-effort
  }
}

async function rawRequest(method: string, path: string, body?: unknown): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function rawFormData(path: string, formData: FormData): Promise<Response> {
  return fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: formData,
  });
}

async function logoutOnRejectedRefresh(fallback: string): Promise<never> {
  await triggerForceLogout(lastRefreshRejectReason || fallback);
  throw new ApiError(401, lastRefreshRejectReason || fallback);
}

async function withAuthRetry(
  doFetch: () => Promise<Response>,
  opts?: { silent?: boolean }
): Promise<Response> {
  let res = await doFetch();
  if (res.status !== 401) return res;

  const reason = await readErrorMessage(res);

  if (opts?.silent) {
    if (!isHardSessionKill(reason) && refreshToken) {
      const outcome = await tryRefreshTokens();
      if (outcome === 'ok') return doFetch();
    }
    return res;
  }

  if (isHardSessionKill(reason)) {
    await triggerForceLogout(reason);
    throw new ApiError(401, reason);
  }

  const outcome = await tryRefreshTokens();
  if (outcome === 'rejected') {
    return logoutOnRejectedRefresh(reason);
  }
  if (outcome !== 'ok') {
    // Network / 5xx — keep the session and let the caller retry later.
    throw new ApiError(401, reason);
  }

  res = await doFetch();
  if (res.status !== 401) return res;

  const retryReason = await readErrorMessage(res);
  if (isHardSessionKill(retryReason)) {
    await triggerForceLogout(retryReason);
    throw new ApiError(401, retryReason);
  }
  throw new ApiError(401, retryReason);
}

/**
 * Request with the accessToken attached; on 401 calls /auth/refresh once,
 * retries, and forces logout only for a real dead session.
 */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await withAuthRetry(() => rawRequest(method, path, body));

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, (json && json.error) || `Request failed (${res.status})`);
  }
  return json as T;
}

/** Authenticated call that must never sign the user out (FCM, telemetry). */
export async function requestSilent<T>(
  method: string,
  path: string,
  body?: unknown
): Promise<T | null> {
  try {
    const res = await withAuthRetry(() => rawRequest(method, path, body), { silent: true });
    if (!res.ok) return null;
    return (await res.json()) as T;
  } catch {
    return null;
  }
}

/** Multipart upload; leave Content-Type unset so the boundary is set automatically. */
export async function uploadFormData<T>(
  path: string,
  formData: FormData,
  onProgress?: (ratio: number) => void
): Promise<T> {
  if (!onProgress) {
    const res = await withAuthRetry(() => rawFormData(path, formData));
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(res.status, (json && json.error) || `Upload failed (${res.status})`);
    }
    return json as T;
  }

  const send = () =>
    new Promise<{ status: number; json: T | null }>((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `${API_URL}${path}`);
      if (accessToken) xhr.setRequestHeader('Authorization', `Bearer ${accessToken}`);
      xhr.upload.onprogress = ev => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress(Math.min(1, Math.max(0, ev.loaded / ev.total)));
        }
      };
      xhr.onload = () => {
        let json: T | null = null;
        try {
          json = JSON.parse(xhr.responseText) as T;
        } catch {
          json = null;
        }
        resolve({ status: xhr.status, json });
      };
      xhr.onerror = () => reject(new Error('Upload failed'));
      xhr.send(formData);
    });

  let result = await send();
  if (result.status === 401) {
    const errJson = result.json as { error?: string } | null;
    const reason = errJson?.error || 'Unauthorized (401)';
    if (isHardSessionKill(reason)) {
      await triggerForceLogout(reason);
      throw new ApiError(401, reason);
    }
    const outcome = await tryRefreshTokens();
    if (outcome === 'rejected') {
      return logoutOnRejectedRefresh(reason);
    }
    if (outcome !== 'ok') {
      throw new ApiError(401, reason);
    }
    result = await send();
    if (result.status === 401) {
      const retryJson = result.json as { error?: string } | null;
      const retryReason = retryJson?.error || 'Unauthorized (401)';
      if (isHardSessionKill(retryReason)) {
        await triggerForceLogout(retryReason);
      }
      throw new ApiError(401, retryReason);
    }
  }
  if (result.status < 200 || result.status >= 300) {
    const errJson = result.json as { error?: string } | null;
    throw new ApiError(result.status, (errJson && errJson.error) || `Upload failed (${result.status})`);
  }
  return result.json as T;
}
