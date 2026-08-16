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

function isSessionDeadMessage(message: string): boolean {
  const m = message.toLowerCase();
  return (
    m.includes('device session revoked') ||
    m.includes('session revoked') ||
    m.includes('device not approved') ||
    m.includes('account unavailable') ||
    m.includes('invalid session')
  );
}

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
        await saveSession({
          ...stored,
          accessToken: json.accessToken,
          refreshToken: json.refreshToken,
        });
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

/** Clear local auth and notify the session layer (login screen). Safe to call repeatedly. */
export async function triggerForceLogout(reason?: string) {
  if (forceLogoutInFlight) {
    // Still notify UI if tokens linger — handler is idempotent.
    if (onForceLogout) onForceLogout(reason);
    return;
  }
  forceLogoutInFlight = true;
  try {
    // Drop in-memory tokens first so no further request can reuse them.
    accessToken = null;
    refreshToken = null;
    setTokens(null, null);
    if (onForceLogout) onForceLogout(reason);
    await clearSession();
  } finally {
    setTimeout(() => {
      forceLogoutInFlight = false;
    }, 800);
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

  if (res.status !== 401) return res;

  const reason = await readErrorMessage(res);

  // Hard session kills: do not attempt refresh — go straight to login.
  if (isSessionDeadMessage(reason) || !refreshToken) {
    await triggerForceLogout(reason);
    throw new ApiError(401, reason);
  }

  const refreshed = await tryRefreshTokens();
  if (!refreshed) {
    await triggerForceLogout(reason);
    throw new ApiError(401, reason);
  }

  res = await doFetch();
  if (res.status === 401) {
    const retryReason = await readErrorMessage(res);
    await triggerForceLogout(retryReason);
    throw new ApiError(401, retryReason);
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
        if (ev.lengthComputable && ev.total > 0) onProgress(ev.loaded / ev.total);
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
    const refreshed = await tryRefreshTokens();
    if (!refreshed) {
      await triggerForceLogout('Session expired');
      throw new ApiError(401, 'Session expired');
    }
    result = await send();
  }
  if (result.status < 200 || result.status >= 300) {
    const errJson = result.json as { error?: string } | null;
    throw new ApiError(result.status, (errJson && errJson.error) || `Upload failed (${result.status})`);
  }
  return result.json as T;
}
