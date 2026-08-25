import { AppState, DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { api } from '../api/endpoints';
import { emitFcmToken } from '../socket';
import { getStableHardwareId } from '../storage';

export type OpenChat = { conversationId: string; otherUsername: string; messageId?: string };
type RemoteMsg = {
  notification?: { title?: string; body?: string };
  data?: Record<string, string>;
};

let onOpenChat: ((chat: OpenChat) => void) | null = null;
let listenersAttached = false;
let activeConversationId: string | null = null;
let foregroundSurface: 'chats' | 'chat' | 'other' = 'chats';
let lastUploadedToken: string | null = null;
let registerInFlight = false;
let attempts = 0;

export function setPushOpenHandler(fn: ((chat: OpenChat) => void) | null) {
  onOpenChat = fn;
}

function openChat(chat: OpenChat) {
  const conversationId = String(chat.conversationId || '');
  if (!conversationId) return;
  localPush?.cancel?.(conversationId);
  onOpenChat?.({
    conversationId,
    otherUsername: displayName(chat.otherUsername),
    messageId: chat.messageId ? String(chat.messageId) : undefined,
  });
}

export async function takePrefetchedMessages(): Promise<Record<string, unknown>[]> {
  try {
    const raw = await localPush?.takePrefetchedMessages?.();
    if (!raw) return [];
    const list = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return Array.isArray(list) ? list.filter(m => m && m.id && m.conversationId) : [];
  } catch {
    return [];
  }
}

export function consumeLaunchChat() {
  const sub = DeviceEventEmitter.addListener('openChatFromNotification', (chat: OpenChat) => {
    if (chat?.conversationId) openChat(chat);
  });
  const app = AppState.addEventListener('change', state => {
    if (state === 'active') flushLaunchChat();
  });
  flushLaunchChat();
  return () => {
    sub.remove();
    app.remove();
  };
}

export function flushLaunchChat() {
  localPush?.getLaunchChat?.()
    .then(chat => {
      if (chat?.conversationId) openChat(chat);
    })
    .catch(() => {});
}

type LocalPushNative = {
  show?: (
    title: string,
    body: string,
    conversationId: string,
    otherUsername: string,
    messageId: string
  ) => void;
  cancel?: (conversationId: string) => void;
  cancelAll?: () => void;
  getLaunchChat?: () => Promise<OpenChat | null>;
  getFcmToken?: () => Promise<string>;
  prefetchNow?: (messageId: string) => void;
  stashPrefetchedJson?: (body: string) => void;
  takePrefetchedMessages?: () => Promise<string>;
};

const localPush = NativeModules.LocalPush as LocalPushNative | undefined;

function displayName(raw?: string | null): string {
  const s = String(raw || '').trim().replace(/^@/, '');
  if (!s || s.toLowerCase() === 'chat') return 'Someone';
  return s;
}

function previewFromMessage(msg: {
  type?: string;
  content?: string | null;
  mediaName?: string | null;
}): string {
  if (msg.type === 'image') return 'Photo';
  if (msg.type === 'video') return 'Video';
  if (msg.type === 'file') return msg.mediaName || 'File';
  const text = String(msg.content || '').replace(/\s+/g, ' ').trim();
  return text || 'New message';
}

export function setActiveConversationForPush(conversationId: string | null) {
  activeConversationId = conversationId;
  if (conversationId) localPush?.cancel?.(conversationId);
}

export function setForegroundSurface(surface: 'chats' | 'chat' | 'other') {
  foregroundSurface = surface;
}

export function clearAllNotifications() {
  localPush?.cancelAll?.();
}

function shouldShowTray(conversationId: string): boolean {
  if (AppState.currentState !== 'active') return true;
  if (activeConversationId && conversationId === activeConversationId) return false;
  if (foregroundSurface === 'chats') return false;
  return true;
}

export function notifyIncomingMessage(msg: {
  conversationId: string;
  otherUsername: string;
  type?: string;
  content?: string | null;
  mediaName?: string | null;
  id?: string;
}) {
  const conversationId = String(msg.conversationId || '');
  if (!conversationId) return;
  // Background notifications come from FCM. Local tray is only for when the
  // app is open but this chat is not on screen.
  if (AppState.currentState !== 'active') return;
  if (!shouldShowTray(conversationId)) return;
  const name = displayName(msg.otherUsername);
  showTray(name, previewFromMessage(msg), conversationId, name, String(msg.id || ''));
}

function showTray(
  title: string,
  body: string,
  conversationId: string,
  otherUsername: string,
  messageId: string
) {
  try {
    localPush?.show?.(
      displayName(title),
      body || 'New message',
      conversationId,
      displayName(otherUsername),
      messageId
    );
  } catch (err) {
    console.warn('[fcm] local notification failed', err);
  }
}

export function flushPushTokenToSocket() {
  if (lastUploadedToken) emitFcmToken(lastUploadedToken);
}

function report(stage: string, error?: unknown) {
  const message =
    error instanceof Error
      ? error.message
      : error
        ? String(error)
        : '';
  api.reportFcmDebug(stage, message).catch(() => {});
}

function showLocalPush(remote: RemoteMsg) {
  const conversationId = remote?.data?.conversationId || '';
  if (conversationId && !shouldShowTray(conversationId)) {
    if (activeConversationId && conversationId === activeConversationId) {
      localPush?.cancel?.(conversationId);
    }
    return;
  }
  const name = displayName(remote?.data?.otherUsername || remote?.notification?.title);
  const body =
    remote?.data?.body || remote?.notification?.body || 'New message';
  showTray(name, body, conversationId, name, remote?.data?.messageId || '');
}

async function requestNotifyPermission(): Promise<void> {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const messaging = require('@react-native-firebase/messaging').default;
    await Promise.race([
      messaging().requestPermission(),
      new Promise(resolve => setTimeout(resolve, 4000)),
    ]);
  } catch {
    // ignore
  }
  if (Platform.OS !== 'android' || Number(Platform.Version) < 33) return;
  try {
    await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS);
  } catch {
    // Token can still register without the tray permission.
  }
}

async function nativeGetToken(): Promise<string | null> {
  const mod = NativeModules.LocalPush as { getFcmToken?: () => Promise<string> } | undefined;
  if (!mod?.getFcmToken) return null;
  const token = await mod.getFcmToken();
  return token || null;
}

async function jsGetToken(): Promise<string | null> {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const messaging = require('@react-native-firebase/messaging').default;
  try {
    await messaging().registerDeviceForRemoteMessages();
  } catch {
    // iOS-oriented
  }
  const token = await messaging().getToken();
  return token || null;
}

async function uploadToken(token: string): Promise<void> {
  const hardwareId = (await getStableHardwareId()) || undefined;
  const saved = await api.registerFcmToken(token, hardwareId);
  if (!saved?.ok) throw new Error('fcm token upload failed');
  lastUploadedToken = token;
  emitFcmToken(token);
  report('saved', `len=${token.length}`);
}

function attachListeners() {
  if (listenersAttached) return;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const messaging = require('@react-native-firebase/messaging').default;
    listenersAttached = true;
    messaging().onTokenRefresh((next: string) => {
      lastUploadedToken = null;
      uploadToken(next).catch(() => {});
    });
    messaging().onMessage(async (remote: RemoteMsg) => {
      showLocalPush(remote);
      const messageId = remote?.data?.messageId;
      if (messageId) {
        api.markDeliveredRest(messageId).catch(() => {});
      }
    });
    messaging().onNotificationOpenedApp((remote: RemoteMsg) => {
      const conversationId = remote?.data?.conversationId;
      const otherUsername = displayName(remote?.data?.otherUsername || 'Someone');
      const messageId = remote?.data?.messageId;
      if (conversationId) openChat({ conversationId, otherUsername, messageId });
    });
    messaging()
      .getInitialNotification()
      .then((initial: RemoteMsg | null) => {
        if (initial?.data?.conversationId) {
          openChat({
            conversationId: String(initial.data.conversationId),
            otherUsername: displayName(initial.data.otherUsername || 'Someone'),
            messageId: initial.data.messageId,
          });
        }
      })
      .catch(() => {});
  } catch {
    // Native messaging module not ready yet
  }
}

export async function registerPushToken(): Promise<void> {
  if (registerInFlight || lastUploadedToken) return;
  registerInFlight = true;
  attempts += 1;
  try {
    report('start', `attempt=${attempts}`);
    let token: string | null = null;
    let lastErr: unknown = null;
    try {
      token = await nativeGetToken();
    } catch (err) {
      lastErr = err;
      report('native-getToken', err);
    }
    if (!token) {
      try {
        token = await jsGetToken();
      } catch (err) {
        lastErr = err;
        report('js-getToken', err);
      }
    }
    if (!token) {
      throw lastErr || new Error('empty token');
    }
    await uploadToken(token);
    attachListeners();
    void requestNotifyPermission();
  } catch (err) {
    console.warn('[fcm] registerPushToken failed', err);
    report('failed', err);
    if (attempts < 6) {
      const delay = Math.min(15000, 1500 * attempts);
      setTimeout(() => {
        registerInFlight = false;
        void registerPushToken();
      }, delay);
      return;
    }
  } finally {
    if (lastUploadedToken || attempts >= 6) registerInFlight = false;
  }
}

export function listenForPushTokenRefresh(): () => void {
  const sub = AppState.addEventListener('change', state => {
    if (state === 'active') {
      clearAllNotifications();
      if (lastUploadedToken) emitFcmToken(lastUploadedToken);
      else void registerPushToken();
    }
  });
  return () => sub.remove();
}
