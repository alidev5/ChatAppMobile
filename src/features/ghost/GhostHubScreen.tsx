import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, Pressable, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Avatar } from '../../components/ui';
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
import { decryptForChat } from '../../core/e2e/box';
import { loadGhostKey } from '../../core/ghost/keys';
import { G } from './ghostTheme';

function preview(room: GhostLocalRoom): string {
  if (!room.otherMemberId) return 'Waiting for the other person';
  const lm = room.lastMessage;
  if (!lm?.content) return 'Ghost chat';
  const mine = lm.senderMemberId === room.memberId;
  return mine ? `You: ${lm.content}` : lm.content;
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
            content: plain?.text || null,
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
        <Text style={styles.title}>Ghost</Text>
        <View style={styles.iconBtn} />
      </View>
      <Text style={styles.sub}>Timed, encrypted, gone when it ends. 5 chats on this phone.</Text>
      <View style={styles.actions}>
        <Pressable onPress={onStart} style={styles.primary}>
          <Text style={styles.primaryText}>Start</Text>
        </Pressable>
        <Pressable onPress={onJoin} style={styles.secondary}>
          <Text style={styles.secondaryText}>Join</Text>
        </Pressable>
      </View>
      <FlatList
        data={rooms}
        keyExtractor={r => r.roomId}
        contentContainerStyle={{ flexGrow: 1, paddingBottom: 24 }}
        ListEmptyComponent={
          <Text style={styles.empty}>No live ghost chats. Start one or join with a code.</Text>
        }
        renderItem={({ item }) => {
          const unread = item.unreadCount || 0;
          const mine = item.lastMessage?.senderMemberId === item.memberId;
          return (
            <Pressable onPress={() => onOpenRoom(item)} style={styles.row}>
              <View>
                <Avatar name={item.localName} size={48} />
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
    paddingHorizontal: 8,
    minHeight: 52,
  },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  title: { flex: 1, textAlign: 'center', color: G.accent, fontSize: 26, fontWeight: '800' },
  sub: { color: G.mute, paddingHorizontal: 20, marginBottom: 16, lineHeight: 20 },
  actions: { flexDirection: 'row', gap: 10, paddingHorizontal: 20, marginBottom: 12 },
  primary: {
    flex: 1,
    backgroundColor: G.accent,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
  },
  primaryText: { color: G.bg, fontWeight: '800', fontSize: 16 },
  secondary: {
    flex: 1,
    backgroundColor: G.card,
    borderRadius: 14,
    paddingVertical: 12,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: G.line,
  },
  secondaryText: { color: G.accent, fontWeight: '800', fontSize: 16 },
  empty: { color: G.mute, paddingHorizontal: 20, paddingTop: 32, lineHeight: 20 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 12,
    backgroundColor: G.surface,
  },
  dot: {
    position: 'absolute',
    right: 1,
    bottom: 1,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: G.success,
    borderWidth: 2,
    borderColor: G.surface,
  },
  body: { flex: 1, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: G.line, paddingBottom: 12 },
  top: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  name: { color: G.text, fontSize: 17, fontWeight: '600', flex: 1 },
  unread: { fontWeight: '800' },
  time: { color: G.mute, fontSize: 12, fontVariant: ['tabular-nums'], fontWeight: '600' },
  timeUnread: { color: G.accent },
  bottom: { flexDirection: 'row', alignItems: 'center', gap: 4, marginTop: 3 },
  preview: { color: G.mute, flex: 1, fontSize: 14 },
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
  badgeText: { color: G.bg, fontSize: 11, fontWeight: '800' },
});
