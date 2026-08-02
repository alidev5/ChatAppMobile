import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from './core/state/SessionContext';
import { useChat } from './core/state/ChatContext';
import { ConversationsScreen } from './features/chat/ConversationsScreen';
import { FriendsScreen } from './features/friends/FriendsScreen';
import { SearchScreen } from './features/search/SearchScreen';
import { ChatIcon, MoreIcon, PeopleIcon, SearchIcon } from './components/icons';
import { Avatar } from './components/ui';
import { useToast } from './components/Toast';
import { colors, spacing, shadow, radius } from './theme';
import { api } from './core/api/endpoints';
import { triggerForceLogout } from './core/api/client';
import type { ConversationSummary } from './core/api/endpoints';
import { getDeviceId } from './core/storage';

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
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
  onOpenDevices: () => void;
  onOpenBlocked: () => void;
}) {
  const { user, logout } = useSession();
  const { refreshConversations } = useChat();
  const { showToast } = useToast();
  const [tab, setTab] = useState<Tab>('chats');
  const [menuOpen, setMenuOpen] = useState(false);
  const shownRef = useRef(new Set<string>());

  const pollNotifications = useCallback(async () => {
    try {
      const items = await api.listNotifications();
      const myDeviceId = await getDeviceId();
      const unread = items.filter(
        n =>
          !n.readAt &&
          (n.type === 'device_approved' || n.type === 'device_rejected')
      );
      const fresh = unread.filter(n => !shownRef.current.has(n.id));
      if (fresh.length === 0) return;

      // Revoke / reject for THIS device, or admin force-logout → hard logout immediately.
      const kill = fresh.find(n => {
        if (n.type !== 'device_rejected') return false;
        const reason = n.meta && typeof n.meta.reason === 'string' ? n.meta.reason : '';
        if (reason === 'force_logout') return true;
        const metaId = n.meta && typeof n.meta.deviceId === 'string' ? n.meta.deviceId : null;
        return !metaId || metaId === myDeviceId;
      });
      if (kill) {
        for (const n of fresh) shownRef.current.add(n.id);
        const reason =
          kill.meta && kill.meta.reason === 'force_logout'
            ? 'Session revoked'
            : 'Device session revoked';
        await triggerForceLogout(reason);
        return;
      }

      for (const n of fresh) {
        shownRef.current.add(n.id);
        const tone = n.type === 'device_approved' ? 'success' : 'danger';
        showToast(n.title, n.body || undefined, tone);
      }
      await api.markNotificationsRead(fresh.map(n => n.id));
    } catch {
      // best-effort; 401 already forces logout via the API client
    }
  }, [showToast]);

  useEffect(() => {
    if (!user) return;
    pollNotifications();
    const interval = setInterval(pollNotifications, NOTIFICATION_POLL_MS);
    return () => clearInterval(interval);
  }, [user, pollNotifications]);

  useEffect(() => {
    if (!user) return;
    void refreshConversations().catch(() => {});
  }, [user, refreshConversations]);

  const onLogout = () => {
    setMenuOpen(false);
    logout();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>{TAB_TITLES[tab]}</Text>
        <View style={styles.headerActions}>
          {user ? <Avatar name={user.username} size={32} /> : null}
          <Pressable
            onPress={() => setMenuOpen(true)}
            hitSlop={12}
            style={styles.menuButton}>
            <MoreIcon color={colors.textPrimary} size={20} />
          </Pressable>
        </View>
      </View>

      <View style={{ flex: 1 }}>
        {tab === 'chats' ? (
          <ConversationsScreen onOpenConversation={onOpenConversation} />
        ) : tab === 'friends' ? (
          <FriendsScreen />
        ) : (
          <SearchScreen />
        )}
      </View>

      <View style={styles.tabBar}>
        {TABS.map(({ key, label, Icon }) => {
          const active = tab === key;
          return (
            <Pressable key={key} style={styles.tabItem} onPress={() => setTab(key)}>
              <View style={[styles.tabIconWrap, active && styles.tabIconWrapActive]}>
                <Icon color={active ? colors.primary : colors.textMuted} size={21} />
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

const styles = StyleSheet.create({
  safe: {
    flex: 1,
    backgroundColor: colors.background,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: spacing.sm,
  },
  headerTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: colors.textPrimary,
    letterSpacing: -0.5,
  },
  headerActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
  },
  menuButton: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: colors.surface,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
    paddingTop: spacing.sm,
    paddingBottom: spacing.sm,
    ...shadow.floating,
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    gap: 3,
  },
  tabIconWrap: {
    width: 52,
    height: 30,
    borderRadius: radius.full,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIconWrapActive: {
    backgroundColor: colors.primarySoft,
  },
  tabLabel: {
    fontSize: 11.5,
    fontWeight: '600',
    color: colors.textMuted,
  },
  tabLabelActive: {
    color: colors.primary,
  },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: colors.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.lg,
    paddingBottom: spacing.xl,
  },
  sheetItem: {
    paddingVertical: spacing.lg,
    paddingHorizontal: spacing.sm,
    borderRadius: radius.md,
  },
  sheetItemPressed: {
    backgroundColor: colors.background,
  },
  sheetItemText: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.textPrimary,
  },
  sheetCancel: {
    marginTop: spacing.sm,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.border,
  },
  sheetCancelText: {
    fontSize: 17,
    fontWeight: '600',
    color: colors.textSecondary,
    textAlign: 'center',
  },
});
