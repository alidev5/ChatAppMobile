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

let accessToken: string | null = null;
let refreshToken: string | null = null;
let onForceLogout: ForceLogoutListener | null = null;
let onTokensRefreshed: ((access: string) => void) | null = null;
let forceLogoutInFlight = false;

export function setTokens(access: string | null, refresh: string | null) {
  accessToken = access;
  refreshToken = refresh;
}

export function getAccessToken() {
  return accessToken;
}

export function setForceLogoutHandler(fn: ForceLogoutListener) {
  onForceLogout = fn;
}

export function setTokensRefreshedHandler(fn: (access: string) => void) {
  onTokensRefreshed = fn;
}

let refreshPromise: Promise<boolean> | null = null;

/** Rotate tokens via /auth/refresh. Returns true on success. Deduplicates concurrent calls. */
export async function tryRefreshTokens(): Promise<boolean> {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    if (!refreshToken) return false;
    try {
      const res = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken }),
      });
      if (!res.ok) return false;
      const json = await res.json();
      accessToken = json.accessToken;
      refreshToken = json.refreshToken;
      const stored = await loadSession();
      if (stored) {
        await saveSession({ ...stored, accessToken: json.accessToken, refreshToken: json.refreshToken });
      }
      if (onTokensRefreshed && accessToken) onTokensRefreshed(accessToken);
      return true;
    } catch {
      return false;
    } finally {
      refreshPromise = null;
    }
  })();
  return refreshPromise;
}

async function triggerForceLogout(reason?: string) {
  if (forceLogoutInFlight) return;
  forceLogoutInFlight = true;
  try {
    await clearSession();
    setTokens(null, null);
    refreshToken = null;
    if (onForceLogout) onForceLogout(reason);
  } finally {
    // Allow a later login session to force-logout again.
    setTimeout(() => {
      forceLogoutInFlight = false;
    }, 500);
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
  // Do NOT set Content-Type — fetch must attach the multipart boundary.
  return fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: {
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
    },
    body: formData,
  });
}

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const json = await res.clone().json();
    if (json && typeof json.error === 'string') return json.error;
  } catch {
    // ignore
  }
  return 'Session expired';
}

async function withAuthRetry(doFetch: () => Promise<Response>): Promise<Response> {
  let res = await doFetch();

  if (res.status === 401 && refreshToken) {
    const refreshed = await tryRefreshTokens();
    if (refreshed) {
      res = await doFetch();
    } else {
      const reason = await readErrorMessage(res);
      await triggerForceLogout(reason);
      throw new ApiError(401, reason);
    }
  }

  // Refresh succeeded but the retried call is still unauthorized (e.g. device
  // was revoked / force-logged-out) — clear session and return to login.
  if (res.status === 401) {
    const reason = await readErrorMessage(res);
    await triggerForceLogout(reason);
    throw new ApiError(401, reason);
  }

  return res;
}

/**
 * Request with the accessToken attached; on 401 calls /auth/refresh once,
 * retries, and forces logout if that also fails.
 */
export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await withAuthRetry(() => rawRequest(method, path, body));

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, (json && json.error) || `Request failed (${res.status})`);
  }
  return json as T;
}

/** Multipart upload; leave Content-Type unset so the boundary is set automatically. */
export async function uploadFormData<T>(path: string, formData: FormData): Promise<T> {
  const res = await withAuthRetry(() => rawFormData(path, formData));

  const json = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(res.status, (json && json.error) || `Upload failed (${res.status})`);
  }
  return json as T;
}
