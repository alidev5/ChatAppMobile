import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useIsFocused } from '@react-navigation/native';
import { useSession } from './core/state/SessionContext';
import { useChat } from './core/state/ChatContext';
import { ConversationsScreen } from './features/chat/ConversationsScreen';
import { FriendsScreen } from './features/friends/FriendsScreen';
import { SearchScreen } from './features/search/SearchScreen';
import { ChatIcon, PeopleIcon, SearchIcon, SettingsIcon } from './components/icons';
import { Avatar } from './components/ui';
import { useToast } from './components/Toast';
import { radius, spacing, type ColorTokens } from './theme';
import { api } from './core/api/endpoints';
import { onFriendLive } from './core/socket';
import { setForegroundSurface } from './core/push/fcm';
import type { ConversationSummary } from './core/api/endpoints';
import { useColors, useThemedStyles } from './ThemeContext';

const NOTIFICATION_POLL_MS = 8000;

type Tab = 'chats' | 'friends' | 'search';

const TABS: { key: Tab; label: string; Icon: typeof ChatIcon }[] = [
  { key: 'chats', label: 'Chats', Icon: ChatIcon },
  { key: 'friends', label: 'Friends', Icon: PeopleIcon },
  { key: 'search', label: 'Search', Icon: SearchIcon },
];

const TAB_TITLES: Record<Tab, string> = {
  chats: 'Chats',
  friends: 'Friends',
  search: 'Find people',
};

export function HomeScreen({
  onOpenConversation,
  onOpenDevices,
  onOpenBlocked,
  onOpenSecurity,
  onOpenPrivacy,
  onOpenGhost,
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
  onOpenDevices: () => void;
  onOpenBlocked: () => void;
  onOpenSecurity: () => void;
  onOpenPrivacy: () => void;
  onOpenGhost: () => void;
}) {
  const { user, logout } = useSession();
  const { conversations, refreshConversations } = useChat();
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { showToast } = useToast();
  const homeFocused = useIsFocused();
  const [tab, setTab] = useState<Tab>('chats');
  const [menuOpen, setMenuOpen] = useState(false);
  const [incomingRequestCount, setIncomingRequestCount] = useState(0);
  const shownRef = useRef(new Set<string>());

  const unreadChatCount = useMemo(
    () => conversations.filter(c => (c.unreadCount || 0) > 0).length,
    [conversations]
  );

  const refreshIncomingCount = useCallback(async () => {
    try {
      const reqs = await api.getFriendRequests();
      setIncomingRequestCount(reqs.incoming.length);
    } catch {
      // badge is best-effort
    }
  }, []);

  const pollNotifications = useCallback(async () => {
    try {
      const items = await api.listNotifications();
      const unread = items.filter(
        n =>
          !n.readAt &&
          (n.type === 'device_approved' || n.type === 'device_rejected')
      );
      const fresh = unread.filter(n => !shownRef.current.has(n.id));
      if (fresh.length === 0) return;

      // Notifications are informational only. Real revokes/force-logouts are
      // enforced by the 2s session ping (401 → login screen) — kicking from
      // here caused an infinite logout loop on stale unread notices.
      for (const n of fresh) {
        shownRef.current.add(n.id);
        if (n.type === 'device_approved') {
          showToast(n.title, n.body || undefined, 'success');
        }
      }
      await api.markNotificationsRead(fresh.map(n => n.id));
    } catch {
      // best-effort; 401 already forces logout via the API client
    }
  }, [showToast]);

  useEffect(() => {
    if (!user) return;
    const t = setTimeout(() => {
      void pollNotifications();
    }, 2500);
    const interval = setInterval(pollNotifications, NOTIFICATION_POLL_MS);
    return () => {
      clearTimeout(t);
      clearInterval(interval);
    };
  }, [user, pollNotifications]);

  useEffect(() => {
    if (!homeFocused) return;
    setForegroundSurface(tab === 'chats' ? 'chats' : 'other');
  }, [homeFocused, tab]);

  useEffect(() => {
    if (!user) {
      setIncomingRequestCount(0);
      return;
    }
    void refreshIncomingCount();
    return onFriendLive(event => {
      if (event.type === 'request' || event.type === 'request-gone') {
        void refreshIncomingCount();
      }
      if (event.type === 'accepted' || event.type === 'removed') {
        void refreshConversations();
        void refreshIncomingCount();
      }
    });
  }, [user, refreshIncomingCount, refreshConversations]);

  const onLogout = () => {
    setMenuOpen(false);
    logout();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.brandBar}>
        {user ? (
          <View style={styles.menuButton}>
            <Avatar name={user.username} size={32} />
          </View>
        ) : (
          <View style={styles.brandSide} />
        )}
        <Text style={styles.wordmark} pointerEvents="none">
          chapp
        </Text>
        <Pressable onPress={() => setMenuOpen(true)} hitSlop={12} style={styles.menuButton}>
          <SettingsIcon color={colors.textSecondary} size={22} />
        </Pressable>
      </View>
      <Text style={styles.pageTitle}>{TAB_TITLES[tab]}</Text>

      <View style={{ flex: 1 }}>
        {tab === 'chats' ? (
          <ConversationsScreen onOpenConversation={onOpenConversation} />
        ) : tab === 'friends' ? (
          <FriendsScreen onOpenConversation={onOpenConversation} />
        ) : (
          <SearchScreen onOpenConversation={onOpenConversation} />
        )}
      </View>

      <View style={styles.tabBar}>
        {TABS.map(({ key, label, Icon }) => {
          const active = tab === key;
          const badge =
            key === 'chats' ? unreadChatCount : key === 'friends' ? incomingRequestCount : 0;
          return (
            <Pressable key={key} style={styles.tabItem} onPress={() => setTab(key)}>
              <View style={styles.tabIconOuter}>
                <View style={[styles.tabIconWrap, active && styles.tabIconWrapActive]}>
                  <Icon color={active ? colors.primary : colors.textMuted} size={21} />
                </View>
                {badge > 0 ? (
                  <View style={styles.tabBadge}>
                    <Text style={styles.tabBadgeText}>{badge > 99 ? '99+' : String(badge)}</Text>
                  </View>
                ) : null}
              </View>
              <Text style={[styles.tabLabel, active && styles.tabLabelActive]}>{label}</Text>
            </Pressable>
          );
        })}
      </View>

      <Modal
        visible={menuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setMenuOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setMenuOpen(false)} />
          <View style={styles.sheet}>
            <View style={styles.sheetHandle} />
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onOpenGhost();
              }}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Ghost Mode</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onOpenDevices();
              }}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Devices</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onOpenBlocked();
              }}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Blocked</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onOpenSecurity();
              }}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Security</Text>
            </Pressable>
            <Pressable
              onPress={() => {
                setMenuOpen(false);
                onOpenPrivacy();
              }}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={styles.sheetItemText}>Privacy</Text>
            </Pressable>
            <Pressable
              onPress={onLogout}
              style={({ pressed }) => [styles.sheetItem, pressed && styles.sheetItemPressed]}>
              <Text style={[styles.sheetItemText, { color: colors.danger }]}>Log out</Text>
            </Pressable>
            <Pressable
              onPress={() => setMenuOpen(false)}
              style={({ pressed }) => [
                styles.sheetItem,
                styles.sheetCancel,
                pressed && styles.sheetItemPressed,
              ]}>
              <Text style={styles.sheetCancelText}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function makeStyles(c: ColorTokens) {
  return {
  safe: {
    flex: 1,
    backgroundColor: c.background,
  },
  brandBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    paddingHorizontal: 20,
    backgroundColor: c.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: c.border,
  },
  brandSide: {
    width: 32,
    height: 32,
  },
  wordmark: {
    position: 'absolute',
    left: 0,
    right: 0,
    textAlign: 'center',
    fontSize: 26,
    fontWeight: '800',
    color: c.primary,
    letterSpacing: -0.8,
    textTransform: 'lowercase',
  },
  menuButton: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 1,
  },
  pageTitle: {
    fontSize: 28,
    fontWeight: '700',
    color: c.textPrimary,
    letterSpacing: -0.7,
    paddingHorizontal: 20,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
    backgroundColor: c.background,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: c.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
    paddingTop: 8,
    paddingBottom: 6,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
  },
  tabIconOuter: {
    width: 48,
    height: 32,
    position: 'relative',
  },
  tabIconWrap: {
    width: 48,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  tabIconWrapActive: {
    backgroundColor: c.primarySoft,
  },
  tabBadge: {
    position: 'absolute',
    top: -4,
    right: -2,
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: c.success,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBadgeText: {
    color: '#fff',
    fontSize: 10,
    fontWeight: '800',
    lineHeight: 12,
  },
  tabLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: c.textMuted,
  },
  tabLabelActive: {
    color: c.primary,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: c.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.xl,
  },
  sheetHandle: {
    alignSelf: 'center',
    width: 36,
    height: 4,
    borderRadius: 2,
    backgroundColor: c.borderStrong,
    marginBottom: spacing.md,
  },
  sheetItem: {
    paddingVertical: 15,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  sheetItemPressed: {
    backgroundColor: c.background,
  },
  sheetItemText: {
    fontSize: 17,
    fontWeight: '600',
    color: c.textPrimary,
  },
  sheetCancel: {
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: c.border,
  },
  sheetCancelText: {
    fontSize: 17,
    fontWeight: '600',
    color: c.textSecondary,
    textAlign: 'center',
  },
  };
}

