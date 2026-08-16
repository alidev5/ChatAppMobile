import { AppState, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { api } from '../api/endpoints';

type OpenChat = { conversationId: string; otherUsername: string };
type RemoteMsg = {
  notification?: { title?: string; body?: string };
  data?: Record<string, string>;
};

let onOpenChat: ((chat: OpenChat) => void) | null = null;
let listenersAttached = false;
let activeConversationId: string | null = null;
let lastUploadedToken: string | null = null;

export function setPushOpenHandler(fn: ((chat: OpenChat) => void) | null) {
  onOpenChat = fn;
}

export function setActiveConversationForPush(conversationId: string | null) {
  activeConversationId = conversationId;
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

function showLocalPush(remote: RemoteMsg) {
  const conversationId = remote?.data?.conversationId || '';
  if (conversationId && activeConversationId && conversationId === activeConversationId) {
    return;
  }
  const name = remote?.data?.otherUsername || '';
  const title = remote?.notification?.title || (name ? `@${name}` : 'chapp');
  const body = remote?.notification?.body || 'New message';
  try {
    NativeModules.LocalPush?.show(title, body, conversationId, name || 'Chat');
  } catch (err) {
    console.warn('[fcm] local notification failed', err);
  }
}

async function requestNotifyPermission(): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const messaging = require('@react-native-firebase/messaging').default;
    await messaging().requestPermission();
  } catch {
    // fall through to the Android 13 prompt
  }
  if (Platform.OS !== 'android') return;
  if (Number(Platform.Version) < 33) return;
  try {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {
    // Token can still register; the OS may hide the tray until the user allows it.
  }
}

export function showRemotePush(remote: RemoteMsg) {
  showLocalPush(remote);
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
    if (token !== lastUploadedToken) {
      await api.registerFcmToken(token);
      lastUploadedToken = token;
    }
    if (listenersAttached) return;
    listenersAttached = true;
    messaging().onTokenRefresh((next: string) => {
      lastUploadedToken = null;
      api.registerFcmToken(next).then(() => {
        lastUploadedToken = next;
      }).catch(() => {});
    });
    messaging().onMessage(async (remote: RemoteMsg) => {
      showLocalPush(remote);
    });
    messaging().onNotificationOpenedApp((remote: RemoteMsg) => {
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

export function listenForPushTokenRefresh(): () => void {
  const sub = AppState.addEventListener('change', state => {
    if (state === 'active') void registerPushToken();
  });
  return () => sub.remove();
}
