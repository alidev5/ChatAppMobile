import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { ChevronLeftIcon } from '../../components/icons';
import { ReceiptTicks } from '../../core/chat/ticks';
import { destroyGhostLocal, ghostTimeLeft, sweepExpiredGhostLocal } from '../../core/ghost/wipe';
import {
  listLocalGhostRooms,
  patchLocalGhostRoom,
  type GhostLocalRoom,
} from '../../core/ghost/local';
import {
  disconnectAllGhost,
  ghostRoomId,
  onGhostEnded,
  onGhostExtended,
  onGhostJoined,
  onGhostMessage,
  onGhostPeerChat,
  onGhostStatus,
  syncGhostSockets,
} from '../../core/ghost/socket';
import { decryptForChat, unwrapStoredText } from '../../core/e2e/box';
import { loadGhostKey } from '../../core/ghost/keys';
import { G, GhostAvatar, GhostButton } from './ghostTheme';

function preview(room: GhostLocalRoom): string {
  if (!room.otherMemberId) return 'Waiting for the other person';
  const lm = room.lastMessage;
  if (!lm?.content) return 'Ghost chat';
  const body = unwrapStoredText(lm.content) || lm.content;
  const mine = lm.senderMemberId === room.memberId;
  return mine ? `You: ${body}` : body;
}

export function GhostHubScreen({
  onBack,
  onStart,
  onJoin,
  onOpenRoom,
}: {
  onBack: () => void;
  onStart: () => void;
  onJoin: () => void;
  onOpenRoom: (room: GhostLocalRoom) => void;
}) {
  const [rooms, setRooms] = useState<GhostLocalRoom[]>([]);
  const [, setTick] = useState(0);

  const load = useCallback(async () => {
    await sweepExpiredGhostLocal();
    const list = await listLocalGhostRooms();
    setRooms(list);
    syncGhostSockets(list.map(r => ({ roomId: r.roomId, token: r.token })));
  }, []);

  useEffect(() => {
    void load();
    const clock = setInterval(() => setTick(n => n + 1), 1000);
    const unsubs = [
      onGhostMessage(async m => {
        if (m.kind !== 'text') return;
        const list = await listLocalGhostRooms();
        const room = list.find(r => r.roomId === m.roomId);
        if (!room) return;
        const key = await loadGhostKey(m.roomId);
        const plain = m.e2e && key
          ? decryptForChat(m.e2e, { current: key, previous: [] }, m.senderMemberId === room.memberId)
          : null;
        const viewing = ghostRoomId() === m.roomId;
        await patchLocalGhostRoom(m.roomId, {
          lastMessage: {
            id: m.id,
            content: unwrapStoredText(plain?.text) || plain?.text || null,
            senderMemberId: m.senderMemberId,
            createdAt: typeof m.createdAt === 'string' ? m.createdAt : new Date(m.createdAt).toISOString(),
            status: m.status,
          },
          lastMessageAt: typeof m.createdAt === 'string' ? m.createdAt : new Date(m.createdAt).toISOString(),
          unreadCount: viewing
            ? 0
            : (room.unreadCount || 0) + (m.senderMemberId === room.memberId ? 0 : 1),
        });
        void load();
      }),
      onGhostStatus(async d => {
        const list = await listLocalGhostRooms();
        const room = list.find(r => r.roomId === d.roomId);
        if (!room?.lastMessage || room.lastMessage.id !== d.messageId) return;
        await patchLocalGhostRoom(d.roomId, {
          lastMessage: { ...room.lastMessage, status: d.status as 'sent' | 'delivered' | 'seen' },
        });
        void load();
      }),
      onGhostJoined(async d => {
        await patchLocalGhostRoom(d.roomId, {
          otherPublicKey: d.publicKey,
          otherMemberId: d.memberId,
          otherOrdinal: d.ordinal,
        });
        void load();
      }),
      onGhostPeerChat(async d => {
        await patchLocalGhostRoom(d.roomId, { otherInChat: d.inChat });
        void load();
      }),
      onGhostExtended(async d => {
        await patchLocalGhostRoom(d.roomId, { expiresAt: d.expiresAt });
        void load();
      }),
      onGhostEnded(async d => {
        await destroyGhostLocal(d.roomId);
        void load();
      }),
    ];
    return () => {
      clearInterval(clock);
      unsubs.forEach(u => u());
    };
  }, [load]);

  const leave = () => {
    disconnectAllGhost();
    onBack();
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <View style={styles.header}>
        <Pressable onPress={leave} hitSlop={12} style={styles.iconBtn}>
          <ChevronLeftIcon color={G.text} size={22} />
        </Pressable>
        <Text style={styles.wordmark}>ghost</Text>
        <View style={styles.iconBtn} />
      </View>
      <Text style={styles.pageTitle}>Chats</Text>
      <View style={styles.actions}>
        <GhostButton title="Start a chat" onPress={onStart} />
        <Pressable onPress={onJoin} hitSlop={8} style={styles.joinLink}>
          <Text style={styles.joinText}>Have a code? Join</Text>
        </Pressable>
      </View>
      <FlatList
        data={rooms}
        keyExtractor={r => r.roomId}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
        ListEmptyComponent={
          <Text style={styles.empty}>No chats yet. Start one, or join with a code.</Text>
        }
        renderItem={({ item }) => {
          const unread = item.unreadCount || 0;
          const mine = item.lastMessage?.senderMemberId === item.memberId;
          return (
            <Pressable onPress={() => onOpenRoom(item)} style={styles.row}>
              <View style={styles.avatarWrap}>
                <GhostAvatar name={item.localName} size={48} />
                {item.otherInChat ? <View style={styles.dot} /> : null}
              </View>
              <View style={styles.body}>
                <View style={styles.top}>
                  <Text style={[styles.name, unread > 0 && styles.unread]} numberOfLines={1}>
                    {item.localName}
                  </Text>
                  <Text style={[styles.time, unread > 0 && styles.timeUnread]}>
                    {ghostTimeLeft(item.expiresAt)}
                  </Text>
                </View>
                <View style={styles.bottom}>
                  {mine && item.lastMessage ? (
                    <ReceiptTicks status={item.lastMessage.status} size={13} onDark />
                  ) : null}
                  <Text style={[styles.preview, unread > 0 && styles.previewUnread]} numberOfLines={1}>
                    {preview(item)}
                  </Text>
                  {unread > 0 ? (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{unread > 99 ? '99+' : String(unread)}</Text>
                    </View>
                  ) : null}
                </View>
              </View>
            </Pressable>
          );
        }}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: G.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 52,
    paddingHorizontal: 12,
    backgroundColor: G.surface,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: G.border,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', zIndex: 1 },
  wordmark: {
    position: 'absolute',
    left: 0,
    right: 0,
    textAlign: 'center',
    fontSize: 26,
    fontWeight: '800',
    color: G.accent,
    letterSpacing: -0.8,
    textTransform: 'lowercase',
  },
  pageTitle: {
    fontSize: 28,
    fontWeight: '700',
    color: G.text,
    letterSpacing: -0.7,
    paddingHorizontal: 20,
    paddingTop: 12,
    paddingBottom: 8,
  },
  actions: { paddingHorizontal: 20, marginBottom: 12 },
  joinLink: { alignItems: 'center', paddingVertical: 14 },
  joinText: { color: G.accent, fontSize: 14, fontWeight: '600' },
  empty: {
    color: G.mute,
    paddingHorizontal: 20,
    paddingTop: 40,
    fontSize: 15,
    lineHeight: 22,
    textAlign: 'center',
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 72,
    paddingHorizontal: 20,
    paddingVertical: 11,
    gap: 12,
    backgroundColor: G.surface,
  },
  avatarWrap: { position: 'relative' },
  dot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 13,
    height: 13,
    borderRadius: 7,
    backgroundColor: G.success,
    borderWidth: 2.5,
    borderColor: G.surface,
  },
  body: {
    flex: 1,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: G.border,
    paddingBottom: 12,
  },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, marginBottom: 3 },
  name: { color: G.text, fontSize: 16, fontWeight: '600', letterSpacing: -0.2, flex: 1, marginRight: 8 },
  unread: { fontWeight: '700' },
  time: { color: G.mute, fontSize: 12, fontVariant: ['tabular-nums'] },
  timeUnread: { color: G.accent, fontWeight: '700' },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  preview: { color: G.secondary, flex: 1, fontSize: 13 },
  previewUnread: { color: G.text, fontWeight: '600' },
  badge: {
    minWidth: 20,
    height: 20,
    borderRadius: 10,
    paddingHorizontal: 6,
    backgroundColor: G.accent,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeText: { color: G.bg, fontSize: 11, fontWeight: '700' },
});
