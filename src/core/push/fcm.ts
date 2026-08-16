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

async function requestNotifyPermission(): Promise<void> {
  if (Platform.OS !== 'android') return;
  if (Number(Platform.Version) < 33) return;
  try {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {
    // Token can still register; the OS may hide the tray until the user allows it.
  }
}

export async function registerPushToken(): Promise<void> {
  if (!firebaseAvailable()) {
    console.warn('[fcm] native Firebase is not in this APK');
    return;
  }
  try {
    await requestNotifyPermission();
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const messaging = require('@react-native-firebase/messaging').default;
    try {
      await messaging().registerDeviceForRemoteMessages();
    } catch {
      // iOS-oriented; Android is usually already registered.
    }
    const token = await messaging().getToken();
    if (!token) {
      console.warn('[fcm] getToken returned empty');
      return;
    }
    await api.registerFcmToken(token);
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
  } catch (err) {
    console.warn('[fcm] registerPushToken failed', err);
  }
}
