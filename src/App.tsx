import React, { useEffect } from 'react';
import { ActivityIndicator, StatusBar, View } from 'react-native';
import { registerGlobals } from 'react-native-webrtc';
import { NavigationContainer, DefaultTheme, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider, useSession } from './core/state/SessionContext';
import { ChatProvider } from './core/state/ChatContext';
import { P2pProvider } from './core/p2p/P2pContext';
import { setPushOpenHandler, consumeLaunchChat, flushLaunchChat } from './core/push/fcm';
import { ToastProvider } from './components/Toast';
import { LoginScreen } from './auth/LoginScreen';
import { SignupScreen } from './auth/SignupScreen';
import { VerificationPendingScreen } from './auth/VerificationPendingScreen';
import { DeviceApprovalScreen } from './auth/DeviceApprovalScreen';
import { LoginOtpScreen } from './auth/LoginOtpScreen';
import { HomeScreen } from './HomeScreen';
import { ChatScreen } from './features/chat/ChatScreen';
import { DevicesScreen } from './features/devices/DevicesScreen';
import { BlockedUsersScreen } from './features/blocks/BlockedUsersScreen';
import { BrandMark } from './components/BrandMark';
import { colors } from './theme';
import type { ConversationSummary } from './core/api/endpoints';

registerGlobals();

export type RootStackParamList = {
  Login: undefined;
  Signup: undefined;
  VerificationPending: { email: string };
  DeviceApproval: { message?: string };
  LoginOtp: {
    emailOrUsername: string;
    password: string;
    emailMasked: string;
    cooldownSeconds?: number;
  };
  Home: undefined;
  Chat: { conversationId: string; otherUsername: string };
  Devices: undefined;
  Blocked: undefined;
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

let pendingPushChat: { conversationId: string; otherUsername: string } | null = null;

function goToChatFromPush(chat: { conversationId: string; otherUsername: string }) {
  if (navigationRef.isReady()) {
    navigationRef.navigate('Chat', chat);
  } else {
    pendingPushChat = chat;
  }
}

function flushPendingPushChat() {
  if (!pendingPushChat || !navigationRef.isReady()) return;
  const chat = pendingPushChat;
  pendingPushChat = null;
  navigationRef.navigate('Chat', chat);
}

const navTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: colors.background,
    primary: colors.primary,
  },
};

function Router() {
  const { booting, user } = useSession();

  useEffect(() => {
    if (!booting && user) {
      flushLaunchChat();
      flushPendingPushChat();
    }
  }, [booting, user]);

  if (booting) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, gap: 16 }}>
        <BrandMark size={72} />
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <Stack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
      {user ? (
        <>
          <Stack.Screen name="Home">
            {({ navigation }) => (
              <HomeScreen
                onOpenConversation={(conversation: ConversationSummary) =>
                  navigation.navigate('Chat', {
                    conversationId: conversation.id,
                    otherUsername: conversation.otherUsername || 'Chat',
                  })
                }
                onOpenDevices={() => navigation.navigate('Devices')}
                onOpenBlocked={() => navigation.navigate('Blocked')}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="Chat">
            {({ route, navigation }) => (
              <ChatScreen
                conversationId={route.params.conversationId}
                otherUsername={route.params.otherUsername}
                onBack={() => navigation.goBack()}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="Devices">
            {({ navigation }) => <DevicesScreen onBack={() => navigation.goBack()} />}
          </Stack.Screen>
          <Stack.Screen name="Blocked">
            {({ navigation }) => <BlockedUsersScreen onBack={() => navigation.goBack()} />}
          </Stack.Screen>
        </>
      ) : (
        <>
          <Stack.Screen name="Login" component={LoginScreen} />
          <Stack.Screen name="Signup" component={SignupScreen} />
          <Stack.Screen name="VerificationPending" component={VerificationPendingScreen} />
          <Stack.Screen name="DeviceApproval" component={DeviceApprovalScreen} />
          <Stack.Screen name="LoginOtp" component={LoginOtpScreen} />
        </>
      )}
    </Stack.Navigator>
  );
}

export default function App() {
  useEffect(() => {
    setPushOpenHandler(goToChatFromPush);
    const stop = consumeLaunchChat();
    return () => {
      setPushOpenHandler(null);
      stop();
    };
  }, []);

  return (
    <SafeAreaProvider>
      <StatusBar barStyle="dark-content" backgroundColor={colors.background} />
      <ToastProvider>
        <SessionProvider>
          <ChatProvider>
            <P2pProvider>
              <NavigationContainer
                ref={navigationRef}
                theme={navTheme}
                onReady={() => flushPendingPushChat()}
              >
                <Router />
              </NavigationContainer>
            </P2pProvider>
          </ChatProvider>
        </SessionProvider>
      </ToastProvider>
    </SafeAreaProvider>
  );
}
