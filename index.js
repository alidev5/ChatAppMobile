/**
 * @format
 */

import { AppRegistry, NativeModules } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';
import { API_URL } from './src/core/api/config';
import { loadSession } from './src/core/storage';

async function markDeliveredFromPush(messageId) {
  if (!messageId) return;
  try {
    const session = await loadSession();
    if (!session?.accessToken) return;
    await fetch(`${API_URL}/messages/${encodeURIComponent(messageId)}/delivered`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${session.accessToken}`,
        'Content-Type': 'application/json',
      },
    });
  } catch {
    // Headless; never sign the user out from a notification.
  }
}

async function prefetchMessageFromPush(messageId) {
  if (!messageId) return;
  try {
    NativeModules.LocalPush?.prefetchNow?.(messageId);
  } catch {
    // Native GET from ChatMessagingService is the main path.
  }
  try {
    const session = await loadSession();
    if (!session?.accessToken) return;
    const res = await fetch(`${API_URL}/messages/${encodeURIComponent(messageId)}`, {
      headers: { Authorization: `Bearer ${session.accessToken}` },
    });
    if (!res.ok) return;
    const body = await res.text();
    if (body) NativeModules.LocalPush?.stashPrefetchedJson?.(body);
  } catch {
    // Headless; opening the chat still pulls the message.
  }
}

try {
  // Must be registered before the app component — required for background FCM.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const messaging = require('@react-native-firebase/messaging').default;
  messaging().setBackgroundMessageHandler(async remote => {
    const data = remote?.data || {};
    const name = String(data.otherUsername || remote?.notification?.title || 'Someone').replace(
      /^@/,
      ''
    );
    const body = data.body || remote?.notification?.body || 'New message';
    try {
      NativeModules.LocalPush?.show(
        name,
        body,
        data.conversationId || '',
        name,
        data.messageId || ''
      );
    } catch {
      // Headless display is best-effort.
    }
    await Promise.all([
      markDeliveredFromPush(String(data.messageId || '')),
      prefetchMessageFromPush(String(data.messageId || '')),
    ]);
  });
} catch {
  // Firebase native module is absent until google-services.json is in the APK.
}

AppRegistry.registerComponent(appName, () => App);
