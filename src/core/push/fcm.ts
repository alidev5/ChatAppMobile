import { PermissionsAndroid, Platform } from 'react-native';
import { api } from '../api/endpoints';

type OpenChat = { conversationId: string; otherUsername: string };

let onOpenChat: ((chat: OpenChat) => void) | null = null;

export function setPushOpenHandler(fn: ((chat: OpenChat) => void) | null) {
  onOpenChat = fn;
}

function firebaseAvailable(): boolean {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@react-native-firebase/app');
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    require('@react-native-firebase/messaging');
    return true;
  } catch {
    return false;
  }
}

async function requestNotifyPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 33) return true;
  try {
    const result = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
    );
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

export async function registerPushToken(): Promise<void> {
  if (!firebaseAvailable()) return;
  try {
    await requestNotifyPermission();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const messaging = require('@react-native-firebase/messaging').default;
    await messaging().registerDeviceForRemoteMessages();
    const token = await messaging().getToken();
    if (token) await api.registerFcmToken(token);
    messaging().onTokenRefresh((next: string) => {
      api.registerFcmToken(next).catch(() => {});
    });
    messaging().onNotificationOpenedApp((remote: { data?: Record<string, string> }) => {
      const conversationId = remote?.data?.conversationId;
      const otherUsername = remote?.data?.otherUsername || 'Chat';
      if (conversationId && onOpenChat) onOpenChat({ conversationId, otherUsername });
    });
    const initial = await messaging().getInitialNotification();
    if (initial?.data?.conversationId && onOpenChat) {
      onOpenChat({
        conversationId: String(initial.data.conversationId),
        otherUsername: String(initial.data.otherUsername || 'Chat'),
      });
    }
  } catch {
    // Native Firebase is optional until google-services.json is added.
  }
}
