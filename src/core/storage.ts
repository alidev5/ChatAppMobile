import * as Keychain from 'react-native-keychain';

const SESSION_SERVICE = 'chatapp.session';
const DEVICE_SERVICE = 'chatapp.device';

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

/** Stable per-install device id, generated once and kept in the keychain. */
export async function getDeviceId(): Promise<string> {
  const creds = await Keychain.getGenericPassword({ service: DEVICE_SERVICE });
  if (creds) return creds.password;
  const id = randomId();
  await Keychain.setGenericPassword('deviceId', id, { service: DEVICE_SERVICE });
  return id;
}
