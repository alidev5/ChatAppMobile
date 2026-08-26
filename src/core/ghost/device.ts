import * as Keychain from 'react-native-keychain';

const SERVICE = 'chatapp.ghost.device';

function randomId(): string {
  const hex = '0123456789abcdef';
  let out = '';
  for (let i = 0; i < 32; i += 1) out += hex[Math.floor(Math.random() * 16)];
  return out;
}

export async function getGhostDeviceId(): Promise<string> {
  const creds = await Keychain.getGenericPassword({ service: SERVICE });
  if (!creds || !creds.password) {
    const id = randomId();
    await Keychain.setGenericPassword('ghost-device', id, { service: SERVICE });
    return id;
  }
  return creds.password;
}
