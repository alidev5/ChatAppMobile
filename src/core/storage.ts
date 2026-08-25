import * as Keychain from 'react-native-keychain';
import { NativeModules } from 'react-native';

const SESSION_SERVICE = 'chatapp.session';
const DEVICE_SERVICE = 'chatapp.device';
const THEME_SERVICE = 'chapp.theme';

export type ThemeMode = 'light' | 'dark';

export async function saveThemeMode(mode: ThemeMode): Promise<void> {
  await Keychain.setGenericPassword('theme', mode, { service: THEME_SERVICE });
}

export async function loadThemeMode(): Promise<ThemeMode | null> {
  const creds = await Keychain.getGenericPassword({ service: THEME_SERVICE });
  if (!creds) return null;
  return creds.password === 'dark' ? 'dark' : 'light';
}

export type StoredSession = {
  accessToken: string;
  refreshToken: string;
  user: { id: string; username: string };
};

export async function saveSession(session: StoredSession): Promise<void> {
  await Keychain.setGenericPassword('session', JSON.stringify(session), {
    service: SESSION_SERVICE,
  });
}

export async function loadSession(): Promise<StoredSession | null> {
  const creds = await Keychain.getGenericPassword({ service: SESSION_SERVICE });
  if (!creds) return null;
  try {
    return JSON.parse(creds.password) as StoredSession;
  } catch {
    return null;
  }
}

export async function clearSession(): Promise<void> {
  await Keychain.resetGenericPassword({ service: SESSION_SERVICE });
}

function randomId(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i++) out += hex[Math.floor(Math.random() * 16)];
  return out;
}

/** ANDROID_ID / vendor id — survives uninstall. Null if native helper is missing. */
export async function getStableHardwareId(): Promise<string | null> {
  try {
    const native = NativeModules.LocalPush as { getStableDeviceId?: () => Promise<string> } | undefined;
    const id = await native?.getStableDeviceId?.();
    const trimmed = String(id || '').trim();
    if (trimmed) return trimmed;
  } catch {
    // iOS / missing native module
  }
  return null;
}

/** Stable per-phone id. Prefers hardware id so reinstall keeps the same device. */
export async function getDeviceId(): Promise<string> {
  const hardware = await getStableHardwareId();
  if (hardware) {
    await Keychain.setGenericPassword('deviceId', hardware, { service: DEVICE_SERVICE });
    return hardware;
  }
  const creds = await Keychain.getGenericPassword({ service: DEVICE_SERVICE });
  if (creds) return creds.password;
  const id = randomId();
  await Keychain.setGenericPassword('deviceId', id, { service: DEVICE_SERVICE });
  return id;
}
