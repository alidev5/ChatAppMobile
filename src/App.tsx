import React, { useEffect } from 'react';
import { ActivityIndicator, StatusBar, View } from 'react-native';
import { registerGlobals } from 'react-native-webrtc';
import { NavigationContainer, DefaultTheme, createNavigationContainerRef } from '@react-navigation/native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider, useSession } from './core/state/SessionContext';
import { E2eProvider, useE2e } from './core/e2e/E2eContext';
import { ChatProvider } from './core/state/ChatContext';
import { P2pProvider } from './core/p2p/P2pContext';
import { setPushOpenHandler, consumeLaunchChat, flushLaunchChat } from './core/push/fcm';
import { ToastProvider } from './components/Toast';
import { LoginScreen } from './auth/LoginScreen';
import { SignupScreen } from './auth/SignupScreen';
import { VerificationPendingScreen } from './auth/VerificationPendingScreen';
import { DeviceApprovalScreen } from './auth/DeviceApprovalScreen';
import { LoginOtpScreen } from './auth/LoginOtpScreen';
import { ForgotPasswordScreen } from './auth/ForgotPasswordScreen';
import { ResetPasswordScreen } from './auth/ResetPasswordScreen';
import { SetupE2eScreen } from './auth/SetupE2eScreen';
import { RestoreE2eScreen } from './auth/RestoreE2eScreen';
import { HomeScreen } from './HomeScreen';
import { SecurityScreen } from './features/security/SecurityScreen';
import { PrivacyScreen } from './features/privacy/PrivacyScreen';
import { ChatScreen } from './features/chat/ChatScreen';
import { DevicesScreen } from './features/devices/DevicesScreen';
import { BlockedUsersScreen } from './features/blocks/BlockedUsersScreen';
import { GhostHubScreen } from './features/ghost/GhostHubScreen';
import { GhostStartScreen } from './features/ghost/GhostStartScreen';
import { GhostJoinScreen } from './features/ghost/GhostJoinScreen';
import { GhostThreadScreen } from './features/ghost/GhostThreadScreen';
import { BrandMark } from './components/BrandMark';
import { ThemeProvider, useTheme } from './ThemeContext';
import type { ConversationSummary } from './core/api/endpoints';
import { sweepExpiredGhostLocal } from './core/ghost/wipe';

registerGlobals();

export type RootStackParamList = {
  Login: { notice?: string } | undefined;
  Signup: undefined;
  ForgotPassword: undefined;
  ResetPassword: { email: string; emailMasked?: string; cooldownSeconds?: number };
  VerificationPending: { email: string };
  DeviceApproval: { message?: string };
  LoginOtp: {
    emailOrUsername: string;
    password: string;
    emailMasked: string;
    cooldownSeconds?: number;
  };
  Home: undefined;
  Chat: { conversationId: string; otherUsername: string; messageId?: string };
  Devices: undefined;
  Blocked: undefined;
  Security: undefined;
  Privacy: undefined;
  GhostHub: undefined;
  GhostStart: undefined;
  GhostJoin: undefined;
  GhostThread: { roomId: string; token: string };
};

const Stack = createNativeStackNavigator<RootStackParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

let pendingPushChat: { conversationId: string; otherUsername: string; messageId?: string } | null = null;

function goToChatFromPush(chat: { conversationId: string; otherUsername: string; messageId?: string }) {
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

function ThemedNavigation({ children }: { children: React.ReactNode }) {
  const { colors, isDark } = useTheme();
  const navTheme = {
    ...DefaultTheme,
    dark: isDark,
    colors: {
      ...DefaultTheme.colors,
      background: colors.background,
      card: colors.surface,
      primary: colors.primary,
      text: colors.textPrimary,
      border: colors.border,
    },
  };
  return (
    <>
      <StatusBar
        barStyle={isDark ? 'light-content' : 'dark-content'}
        backgroundColor={colors.background}
      />
      <NavigationContainer
        ref={navigationRef}
        theme={navTheme}
        onReady={() => flushPendingPushChat()}>
        {children}
      </NavigationContainer>
    </>
  );
}

function ghostScreens() {
  return (
    <>
      <Stack.Screen name="GhostHub">
        {({ navigation }) => (
          <GhostHubScreen
            onBack={() => navigation.goBack()}
            onStart={() => navigation.navigate('GhostStart')}
            onJoin={() => navigation.navigate('GhostJoin')}
            onOpenRoom={room =>
              navigation.navigate('GhostThread', { roomId: room.roomId, token: room.token })
            }
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="GhostStart">
        {({ navigation }) => (
          <GhostStartScreen
            onBack={() => navigation.goBack()}
            onCreated={(roomId, token) => navigation.replace('GhostThread', { roomId, token })}
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="GhostJoin">
        {({ navigation }) => (
          <GhostJoinScreen
            onBack={() => navigation.goBack()}
            onJoined={(roomId, token) => navigation.replace('GhostThread', { roomId, token })}
          />
        )}
      </Stack.Screen>
      <Stack.Screen name="GhostThread">
        {({ route, navigation }) => (
          <GhostThreadScreen
            roomId={route.params.roomId}
            token={route.params.token}
            onBack={() => navigation.navigate('GhostHub')}
          />
        )}
      </Stack.Screen>
    </>
  );
}

function Router() {
  const { booting, user } = useSession();
  const e2e = useE2e();
  const { colors } = useTheme();

  useEffect(() => {
    void sweepExpiredGhostLocal();
  }, []);

  useEffect(() => {
    if (!booting && user) {
      flushLaunchChat();
      flushPendingPushChat();
    }
  }, [booting, user]);

  if (booting || (user && e2e.status === 'loading')) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background, gap: 16 }}>
        <BrandMark size={88} stacked />
        <ActivityIndicator size="large" color={colors.primary} />
      </View>
    );
  }

  return (
    <Stack.Navigator screenOptions={{ headerShown: false, animation: 'slide_from_right' }}>
      {user && e2e.status === 'setup' ? (
        <Stack.Screen name="Login" component={SetupE2eScreen} />
      ) : user && e2e.status === 'restore' ? (
        <Stack.Screen name="Login" component={RestoreE2eScreen} />
      ) : user ? (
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
                onOpenSecurity={() => navigation.navigate('Security')}
                onOpenPrivacy={() => navigation.navigate('Privacy')}
                onOpenGhost={() => navigation.navigate('GhostHub')}
              />
            )}
          </Stack.Screen>
          <Stack.Screen name="Chat">
            {({ route, navigation }) => (
              <ChatScreen
                conversationId={route.params.conversationId}
                otherUsername={route.params.otherUsername}
                focusMessageId={route.params.messageId}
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
          <Stack.Screen name="Security">
            {({ navigation }) => <SecurityScreen onBack={() => navigation.goBack()} />}
          </Stack.Screen>
          <Stack.Screen name="Privacy">
            {({ navigation }) => <PrivacyScreen onBack={() => navigation.goBack()} />}
          </Stack.Screen>
          {ghostScreens()}
        </>
      ) : (
        <>
          <Stack.Screen name="Login" component={LoginScreen} />
          <Stack.Screen name="Signup" component={SignupScreen} />
          <Stack.Screen name="ForgotPassword" component={ForgotPasswordScreen} />
          <Stack.Screen name="ResetPassword" component={ResetPasswordScreen} />
          <Stack.Screen name="VerificationPending" component={VerificationPendingScreen} />
          <Stack.Screen name="DeviceApproval" component={DeviceApprovalScreen} />
          <Stack.Screen name="LoginOtp" component={LoginOtpScreen} />
          {ghostScreens()}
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
      <ThemeProvider>
        <ToastProvider>
          <SessionProvider>
            <E2eProvider>
            <ChatProvider>
              <P2pProvider>
                <ThemedNavigation>
                  <Router />
                </ThemedNavigation>
              </P2pProvider>
            </ChatProvider>
            </E2eProvider>
          </SessionProvider>
        </ToastProvider>
      </ThemeProvider>
    </SafeAreaProvider>
  );
}
