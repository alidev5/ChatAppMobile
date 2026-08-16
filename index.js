/**
 * @format
 */

import { AppRegistry, NativeModules } from 'react-native';
import App from './src/App';
import { name as appName } from './app.json';

try {
  // Must be registered before the app component — required for background FCM.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const messaging = require('@react-native-firebase/messaging').default;
  messaging().setBackgroundMessageHandler(async (remote) => {
    const data = remote?.data || {};
    const title = remote?.notification?.title || (data.otherUsername ? `@${data.otherUsername}` : 'chapp');
    const body = remote?.notification?.body || 'New message';
    try {
      NativeModules.LocalPush?.show(title, body, data.conversationId || '', data.otherUsername || 'Chat');
    } catch {
      // Headless display is best-effort; the FCM notification payload still shows in the tray.
    }
  });
} catch {
  // Firebase native module is absent until google-services.json is in the APK.
}

AppRegistry.registerComponent(appName, () => App);
