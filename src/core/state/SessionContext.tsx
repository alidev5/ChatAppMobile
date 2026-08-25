import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import { AppState } from 'react-native';
import {
  api,
  AuthTokensResponse,
  LoginNeedsApproval,
  LoginOtpRequired,
  LoginResponse,
} from '../api/endpoints';
import { setTokens, setForceLogoutHandler, hasSessionTokens, refreshIfExpiringSoon } from '../api/client';
import { saveSession, loadSession, clearSession } from '../storage';
import { getDeviceInfo } from '../deviceInfo';
import { connectSocket, disconnectSocket, emitAppPresence, isSocketConnected, onPrivacyUpdated } from '../socket';
import { applyPrivacyUpdate, loadPrivacy, resetPrivacy } from '../privacy';
import { registerPushToken, listenForPushTokenRefresh } from '../push/fcm';

type SessionUser = { id: string; username: string };

export type LoginResult =
  | { status: 'ok' }
  | { status: 'needsApproval'; message: string }
  | {
      status: 'otpRequired';
      emailMasked: string;
      cooldownSeconds: number;
      emailOrUsername: string;
      password: string;
    };

export type SignupResult = { userId: string; message: string; email: string };

type SessionContextValue = {
  booting: boolean;
  user: SessionUser | null;
  login: (emailOrUsername: string, password: string) => Promise<LoginResult>;
  verifyLoginOtp: (emailOrUsername: string, password: string, otp: string) => Promise<LoginResult>;
  resendLoginOtp: (
    emailOrUsername: string,
    password: string
  ) => Promise<{ emailMasked: string; cooldownSeconds: number }>;
  signup: (username: string, email: string, password: string, confirmPassword?: string) => Promise<SignupResult>;
  logout: () => Promise<void>;
};

const SessionContext = createContext<SessionContextValue | null>(null);

const SESSION_PING_MS = 2000;
const SESSION_PING_CONNECTED_MS = 12000;

function isNeedsApproval(data: LoginResponse): data is LoginNeedsApproval {
  return (data as LoginNeedsApproval).needsApproval === true;
}

function isOtpRequired(data: LoginResponse): data is LoginOtpRequired {
  return (data as LoginOtpRequired).otpRequired === true;
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [user, setUser] = useState<SessionUser | null>(null);
  const [refreshTokenValue, setRefreshTokenValue] = useState<string | null>(null);

  const applySession = useCallback(
    async (data: { user: SessionUser; accessToken: string; refreshToken: string }) => {
      setTokens(data.accessToken, data.refreshToken);
      await saveSession(data);
      setRefreshTokenValue(data.refreshToken);
      setUser(data.user);
      connectSocket();
    },
    []
  );

  const teardown = useCallback(async () => {
    // Clear React session first so navigation flips to Login immediately.
    setUser(null);
    setRefreshTokenValue(null);
    setTokens(null, null);
    resetPrivacy();
    disconnectSocket();
    await clearSession();
  }, []);

  // Restore session from the keychain on app start.
  useEffect(() => {
    (async () => {
      try {
        const stored = await loadSession();
        if (stored) {
          setTokens(stored.accessToken, stored.refreshToken);
          setRefreshTokenValue(stored.refreshToken);
          setUser(stored.user);
          connectSocket();
        }
      } finally {
        setBooting(false);
      }
    })();
  }, []);

  // API client calls this when a session is actually revoked (not a blip).
  useEffect(() => {
    setForceLogoutHandler(() => {
      void teardown();
    });
  }, [teardown]);

  // Register FCM whenever we have a user, and again when the app returns to foreground.
  useEffect(() => {
    if (!user) return;
    void registerPushToken();
    const t1 = setTimeout(() => void registerPushToken(), 2000);
    const t2 = setTimeout(() => void registerPushToken(), 8000);
    const stop = listenForPushTokenRefresh();
    return () => {
      clearTimeout(t1);
      clearTimeout(t2);
      stop();
    };
  }, [user]);

  useEffect(() => {
    if (!user) return;
    loadPrivacy().catch(() => {});
    return onPrivacyUpdated(data => applyPrivacyUpdate(data));
  }, [user]);

  // Fast session ping on every authenticated screen (Home, Chat, Devices…).
  useEffect(() => {
    if (!user) return;
    let lastPing = 0;
    const tick = () => {
      if (!hasSessionTokens()) return;
      const minGap = isSocketConnected() ? SESSION_PING_CONNECTED_MS : SESSION_PING_MS;
      if (lastPing && Date.now() - lastPing < minGap) return;
      lastPing = Date.now();
      void refreshIfExpiringSoon().then(() => api.checkSession()).catch(() => {
        // Hard 401s still sign out via the force-logout handler.
        // Network / expired-token refresh failures are retried on the next tick.
      });
    };
    tick();
    const interval = setInterval(tick, SESSION_PING_MS);
    let awayTimer: ReturnType<typeof setTimeout> | null = null;
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') {
        if (awayTimer) {
          clearTimeout(awayTimer);
          awayTimer = null;
        }
        connectSocket();
        emitAppPresence(true);
        tick();
        return;
      }
      if (awayTimer) clearTimeout(awayTimer);
      awayTimer = setTimeout(() => {
        awayTimer = null;
        emitAppPresence(false);
      }, 4000);
    });
    return () => {
      clearInterval(interval);
      if (awayTimer) clearTimeout(awayTimer);
      sub.remove();
    };
  }, [user]);

  const resolveLoginResponse = useCallback(
    async (
      data: LoginResponse,
      emailOrUsername: string,
      password: string
    ): Promise<LoginResult> => {
      if (isNeedsApproval(data)) {
        return { status: 'needsApproval', message: data.message };
      }
      if (isOtpRequired(data)) {
        return {
          status: 'otpRequired',
          emailMasked: data.emailMasked,
          cooldownSeconds: data.cooldownSeconds ?? 60,
          emailOrUsername,
          password,
        };
      }
      const tokens = data as AuthTokensResponse;
      if (!tokens?.accessToken || !tokens?.refreshToken || !tokens?.user) {
        throw new Error('Login incomplete — please try again');
      }
      await applySession(tokens);
      return { status: 'ok' };
    },
    [applySession]
  );

  const login = useCallback(
    async (emailOrUsername: string, password: string): Promise<LoginResult> => {
      const device = await getDeviceInfo();
      const data = await api.login({
        emailOrUsername,
        password,
        ...device,
      });
      return resolveLoginResponse(data, emailOrUsername, password);
    },
    [resolveLoginResponse]
  );

  const verifyLoginOtp = useCallback(
    async (emailOrUsername: string, password: string, otp: string): Promise<LoginResult> => {
      const device = await getDeviceInfo();
      const data = await api.verifyLoginOtp({
        emailOrUsername,
        password,
        otp,
        ...device,
      });
      return resolveLoginResponse(data, emailOrUsername, password);
    },
    [resolveLoginResponse]
  );

  const resendLoginOtp = useCallback(
    async (emailOrUsername: string, password: string) => {
      const data = await api.resendLoginOtp({ emailOrUsername, password });
      return {
        emailMasked: data.emailMasked,
        cooldownSeconds: data.cooldownSeconds ?? 60,
      };
    },
    []
  );

  const signup = useCallback(
    async (
      username: string,
      email: string,
      password: string,
      confirmPassword?: string
    ): Promise<SignupResult> => {
      const device = await getDeviceInfo();
      const data = await api.signup({
        username,
        email,
        password,
        confirmPassword,
        deviceId: device.deviceId,
      });
      // Signup does not issue tokens — caller navigates to verification pending.
      return { userId: String(data.userId), message: data.message, email };
    },
    []
  );

  const logout = useCallback(async () => {
    try {
      if (refreshTokenValue) await api.logout(refreshTokenValue);
    } catch {
      // Server revocation is best-effort; clear locally regardless.
    }
    await teardown();
  }, [refreshTokenValue, teardown]);

  const value = useMemo(
    () => ({ booting, user, login, verifyLoginOtp, resendLoginOtp, signup, logout }),
    [booting, user, login, verifyLoginOtp, resendLoginOtp, signup, logout]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
