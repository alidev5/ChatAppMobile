import { NativeModules, Platform } from 'react-native';

const API_PORT = 4000;

/**
 * In development the backend runs on the same machine as Metro, so derive
 * the host from the URL the JS bundle was loaded from. This works on:
 * - a physical device over USB (host is "localhost", reached via `adb reverse tcp:4000 tcp:4000`,
 *   which the `npm run android` script sets up)
 * - a physical device on the same Wi-Fi (host is the PC's LAN IP)
 * - emulators/simulators
 */
function resolveHost(): string {
  try {
    const scriptURL: string | undefined =
      NativeModules?.SourceCode?.getConstants?.().scriptURL;
    if (scriptURL) {
      const match = scriptURL.match(/^https?:\/\/([^:/]+)/);
      if (match) return match[1];
    }
  } catch {
    // fall through to platform defaults
  }
  return Platform.OS === 'android' ? '10.0.2.2' : 'localhost';
}

/** Deployed backend used by release builds. */
const PROD_API_URL = 'https://chatappbackend-production-e1d9.up.railway.app';

export const API_URL = __DEV__ ? `http://${resolveHost()}:${API_PORT}` : PROD_API_URL;
