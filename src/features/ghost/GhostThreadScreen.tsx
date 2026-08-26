import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Clipboard,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { pick, keepLocalCopy, types, errorCodes, isErrorWithCode } from '@react-native-documents/picker';
import {
  ChevronLeftIcon,
  CloseIcon,
  CopyIcon,
  DirectIcon,
  LockIcon,
  SendIcon,
  TrashIcon,
} from '../../components/icons';
import { LinkedText } from '../../components/LinkedText';
import { joinCopiedMessages } from '../../core/chat/copyText';
import { ReceiptTicks } from '../../core/chat/ticks';
import { encryptForChat, decryptForChat, unwrapStoredText } from '../../core/e2e/box';
import type { E2eKey } from '../../core/e2e/keys';
import { ghostApi, type GhostMessage } from '../../core/ghost/api';
import { loadGhostKey } from '../../core/ghost/keys';
import {
  clearGhostUnread,
  listLocalGhostRooms,
  patchLocalGhostRoom,
  type GhostLocalRoom,
} from '../../core/ghost/local';
import {
  loadGhostCache,
  saveGhostCache,
  type GhostCachedMessage,
} from '../../core/ghost/cache';
import {
  connectGhostSocket,
  ghostDelete,
  ghostDelivered,
  ghostEdit,
  ghostInChat,
  ghostSeen,
  ghostSend,
  ghostTyping,
  onGhostConnect,
  onGhostDeleted,
  onGhostEdited,
  onGhostEnded,
  onGhostExtended,
  onGhostJoined,
  onGhostMessage,
  onGhostPeerChat,
  onGhostStatus,
  onGhostTyping,
  setActiveGhostRoom,
  syncGhostSockets,
} from '../../core/ghost/socket';
import { setGhostP2pUi } from '../../core/ghost/p2pBridge';
import { GHOST_DURATIONS, destroyGhostLocal, ghostTimeLeft } from '../../core/ghost/wipe';
import { acceptIncoming, rejectIncoming, setP2pIceServers, startP2pSend } from '../../core/p2p/engine';
import type { P2pIncoming } from '../../core/p2p/types';
import { guessMime } from '../../core/media/saveToDevice';
import { useToast } from '../../components/Toast';
import { radius, spacing } from '../../theme';
import { GhostDurationChips } from './GhostDurationChips';
import { GhostPinBoxes, codeToDigits } from './GhostPinBoxes';
import { G, GhostButton, GhostSheetHandle } from './ghostTheme';

type ListRow =
  | { type: 'day'; key: string; label: string }
  | { type: 'msg'; key: string; row: GhostCachedMessage };

function dayLabel(iso: string): string {
  const date = new Date(iso);
  const now = new Date();
  if (date.toDateString() === now.toDateString()) return 'Today';
  const y = new Date(now);
  y.setDate(now.getDate() - 1);
  if (date.toDateString() === y.toDateString()) return 'Yesterday';
  return date.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

function clock(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function GhostThreadScreen({
  roomId,
  token,
  onBack,
}: {
  roomId: string;
  token: string;
  onBack: () => void;
}) {
  const { showToast } = useToast();
  const showToastRef = useRef(showToast);
  showToastRef.current = showToast;
  const [local, setLocal] = useState<GhostLocalRoom | null>(null);
  const [myKey, setMyKey] = useState<E2eKey | null>(null);
  const [otherPk, setOtherPk] = useState<string | null>(null);
  const [otherMemberId, setOtherMemberId] = useState<string | null>(null);
  const [expiresAt, setExpiresAt] = useState('');
  const [joinCode, setJoinCode] = useState('');
  const [messages, setMessages] = useState<GhostCachedMessage[]>([]);
  const [draft, setDraft] = useState('');
  const [peerInChat, setPeerInChat] = useState(false);
  const [peerTyping, setPeerTyping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [extendOpen, setExtendOpen] = useState(false);
  const [addMs, setAddMs] = useState(GHOST_DURATIONS[0].ms);
  const [incoming, setIncoming] = useState<P2pIncoming | null>(null);
  const [left, setLeft] = useState('—');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const myIdRef = useRef('');
  const typingRef = useRef(false);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyRef = useRef<E2eKey | null>(null);
  const otherPkRef = useRef<string | null>(null);
  const onBackRef = useRef(onBack);
  onBackRef.current = onBack;
  const waiting = !otherPk;
  const selectionMode = selectedIds.length > 0;

  const reveal = useCallback((row: GhostMessage, key: E2eKey | null): GhostCachedMessage => {
    if (row.kind !== 'text' || !row.e2e || !key) return row;
    const plain = decryptForChat(row.e2e, { current: key, previous: [] }, row.senderMemberId === myIdRef.current);
    return { ...row, content: unwrapStoredText(plain?.text) };
  }, []);

  const persist = useCallback(
    async (list: GhostCachedMessage[]) => {
      setMessages(list);
      await saveGhostCache(roomId, list);
      const last = [...list].reverse().find(m => m.kind === 'text' && m.content);
      if (last) {
        await patchLocalGhostRoom(roomId, {
          lastMessage: {
            id: last.id,
            content: last.content || null,
            senderMemberId: last.senderMemberId,
            createdAt: last.createdAt,
            status: last.status,
          },
          lastMessageAt: last.createdAt,
        });
      }
    },
    [roomId]
  );

  const wipeToHub = useCallback(async () => {
    setActiveGhostRoom(null);
    ghostInChat(false);
    await destroyGhostLocal(roomId);
    onBackRef.current();
  }, [roomId]);

  useEffect(() => {
    let alive = true;
    const unsubs = [
      onGhostMessage(m => {
        if (m.roomId !== roomId) return;
        setMessages(prev => {
          if (prev.some(x => x.id === m.id)) return prev;
          const next = [...prev, reveal(m, keyRef.current)];
          void saveGhostCache(roomId, next);
          return next;
        });
        if (m.kind === 'text' && m.senderMemberId !== myIdRef.current) ghostDelivered(m.id);
        if (m.kind === 'system' && m.system?.ordinal && m.senderMemberId !== myIdRef.current) {
          showToastRef.current('The other person joined');
        }
      }),
      onGhostStatus(d => {
        if (d.roomId !== roomId) return;
        setMessages(prev => prev.map(m => (m.id === d.messageId ? { ...m, status: d.status as GhostCachedMessage['status'] } : m)));
      }),
      onGhostJoined(d => {
        if (d.roomId !== roomId) return;
        setOtherPk(d.publicKey);
        otherPkRef.current = d.publicKey;
        setOtherMemberId(d.memberId);
        void patchLocalGhostRoom(roomId, {
          otherPublicKey: d.publicKey,
          otherMemberId: d.memberId,
          otherOrdinal: d.ordinal,
        });
        if (d.joinEvent) {
          setMessages(prev => (prev.some(x => x.id === d.joinEvent!.id) ? prev : [...prev, d.joinEvent!]));
        }
        showToastRef.current('The other person joined');
      }),
      onGhostEnded(d => {
        if (d.roomId === roomId) void wipeToHub();
      }),
      onGhostExtended(d => {
        if (d.roomId !== roomId) return;
        setExpiresAt(d.expiresAt);
        void patchLocalGhostRoom(roomId, { expiresAt: d.expiresAt });
      }),
      onGhostPeerChat(d => {
        if (d.roomId === roomId) setPeerInChat(!!d.inChat);
      }),
      onGhostTyping(d => {
        if (d.roomId === roomId) setPeerTyping(!!d.typing);
      }),
      onGhostEdited(m => {
        if (m.roomId !== roomId) return;
        setMessages(prev => prev.map(row => (row.id === m.id ? reveal(m, keyRef.current) : row)));
      }),
      onGhostDeleted(d => {
        if (d.roomId !== roomId) return;
        setMessages(prev => prev.filter(m => !d.ids.includes(m.id)));
      }),
    ];

    (async () => {
      const rooms = await listLocalGhostRooms();
      const found = rooms.find(r => r.roomId === roomId) || null;
      const key = await loadGhostKey(roomId);
      if (!alive) return;
      if (!found || !key) {
        setError('This ghost chat is gone on this phone');
        return;
      }
      myIdRef.current = found.memberId;
      setLocal(found);
      setMyKey(key);
      keyRef.current = key;
      setJoinCode(found.joinCode || '');
      setExpiresAt(found.expiresAt);
      setOtherPk(found.otherPublicKey || null);
      otherPkRef.current = found.otherPublicKey || null;
      setOtherMemberId(found.otherMemberId || null);
      syncGhostSockets(rooms.map(r => ({ roomId: r.roomId, token: r.token })));
      connectGhostSocket(found.token || token, found.roomId);
      setActiveGhostRoom(found.roomId);
      await clearGhostUnread(roomId);
      const cached = await loadGhostCache(roomId);
      if (!alive) return;
      if (cached.length) setMessages(cached.map(m => (m.content || m.kind !== 'text' ? m : reveal(m, key))));
      try {
        const ice = await ghostApi.ice();
        setP2pIceServers(ice.iceServers as { urls: string | string[] }[]);
      } catch {
        // stun default
      }
      try {
        const last = cached[cached.length - 1]?.createdAt;
        const snap = await ghostApi.session(found.token || token, cached.length ? last : undefined);
        if (!alive) return;
        setExpiresAt(snap.room.expiresAt);
        if (snap.other) {
          setOtherPk(snap.other.publicKey);
          otherPkRef.current = snap.other.publicKey;
          setOtherMemberId(snap.other.memberId);
          void patchLocalGhostRoom(roomId, {
            otherPublicKey: snap.other.publicKey,
            otherMemberId: snap.other.memberId,
            otherOrdinal: snap.other.ordinal,
            expiresAt: snap.room.expiresAt,
          });
        }
        const incoming = snap.messages.map(m => reveal(m, key));
        const merged = cached.length
          ? [...cached.filter(m => !incoming.some(n => n.id === m.id)), ...incoming].sort((a, b) =>
              String(a.createdAt).localeCompare(String(b.createdAt))
            )
          : incoming;
        await persist(merged);
      } catch (err) {
        if ((err as { status?: number }).status === 410 || (err as { status?: number }).status === 404) {
          await wipeToHub();
        }
      }
    })();

    return () => {
      alive = false;
      unsubs.forEach(u => u());
      ghostInChat(false);
      setActiveGhostRoom(null);
    };
  }, [persist, reveal, roomId, token, wipeToHub]);

  useEffect(() => {
    const tick = () => {
      if (!expiresAt) return;
      if (new Date(expiresAt).getTime() <= Date.now()) {
        void wipeToHub();
        return;
      }
      setLeft(ghostTimeLeft(expiresAt));
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [expiresAt, wipeToHub]);

  useEffect(() => {
    if (waiting) {
      ghostInChat(false);
      return undefined;
    }
    const emit = () => ghostInChat(true);
    emit();
    return onGhostConnect(id => {
      if (id === roomId) emit();
    });
  }, [roomId, waiting]);

  useEffect(() => {
    const unseen = messages
      .filter(m => m.kind === 'text' && m.senderMemberId !== myIdRef.current && m.status !== 'seen')
      .map(m => m.id);
    if (unseen.length && peerInChat) ghostSeen(unseen);
  }, [messages, peerInChat]);

  useEffect(() => {
    setGhostP2pUi({
      onIncoming: req => setIncoming(req),
      onIncomingCleared: () => setIncoming(null),
      onProgress: () => {},
      onComplete: info => {
        setIncoming(null);
        setMessages(prev => {
          const next = [
            ...prev,
            {
              id: info.transferId,
              roomId,
              senderMemberId: info.direction === 'send' ? myIdRef.current : otherMemberId || 'peer',
              kind: 'text' as const,
              content: info.fileName,
              mediaName: info.fileName,
              localUri: info.localUri,
              createdAt: new Date().toISOString(),
              status: 'sent' as const,
            },
          ];
          void saveGhostCache(roomId, next);
          return next;
        });
      },
      onError: message => setError(message),
      onCancelled: () => setIncoming(null),
    });
    return () => setGhostP2pUi(null);
  }, [otherMemberId, roomId]);

  const visibleMessages = useMemo(
    () =>
      messages.filter(m => {
        if (m.kind !== 'system') return true;
        return m.senderMemberId !== myIdRef.current;
      }),
    [messages]
  );

  const listData = useMemo<ListRow[]>(() => {
    const out: ListRow[] = [];
    for (let i = 0; i < visibleMessages.length; i += 1) {
      const row = visibleMessages[i];
      const prev = visibleMessages[i - 1];
      if (!prev || new Date(prev.createdAt).toDateString() !== new Date(row.createdAt).toDateString()) {
        out.push({ type: 'day', key: `day-${row.createdAt}`, label: dayLabel(row.createdAt) });
      }
      out.push({ type: 'msg', key: row.id, row });
    }
    return out.reverse();
  }, [visibleMessages]);

  const selected = visibleMessages.filter(m => selectedIds.includes(m.id));
  const canEdit =
    selected.length === 1 &&
    selected[0].kind === 'text' &&
    selected[0].senderMemberId === myIdRef.current &&
    !!selected[0].content;
  const canDelete = selected.length > 0 && selected.every(m => m.senderMemberId === myIdRef.current && m.kind === 'text');

  const emitTyping = (text: string) => {
    setDraft(text);
    if (!text.trim()) {
      if (typingRef.current) {
        typingRef.current = false;
        ghostTyping(false);
      }
      return;
    }
    if (!typingRef.current) {
      typingRef.current = true;
      ghostTyping(true);
    }
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => {
      typingRef.current = false;
      ghostTyping(false);
    }, 2500);
  };

  const send = async () => {
    const text = draft.trim();
    if (!text || !myKey || !otherPkRef.current) return;
    setDraft('');
    if (typingRef.current) {
      typingRef.current = false;
      ghostTyping(false);
    }
    try {
      const e2e = encryptForChat({ text }, myKey, otherPkRef.current);
      if (editingId) {
        const saved = await ghostEdit(editingId, e2e);
        setEditingId(null);
        await persist(messages.map(m => (m.id === saved.id ? { ...reveal(saved, myKey), content: text } : m)));
        return;
      }
      const saved = await ghostSend(e2e);
      await persist([...messages, { ...saved, content: text }]);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Send failed');
    }
  };

  const sendDirect = async () => {
    if (!peerInChat) {
      setError('They need to be in this ghost chat to receive a direct file.');
      return;
    }
    try {
      const [doc] = await pick({ type: [types.allFiles] });
      if (!doc?.uri) return;
      const [copied] = await keepLocalCopy({
        files: [{ uri: doc.uri, fileName: doc.name ?? `file_${Date.now()}` }],
        destination: 'cachesDirectory',
      });
      if (!copied || copied.status !== 'success' || !copied.localUri) throw new Error('Could not copy that file');
      await startP2pSend({
        conversationId: roomId,
        localUri: copied.localUri,
        fileName: doc.name || 'file',
        mime: guessMime(doc.name, doc.type),
        size: typeof doc.size === 'number' ? doc.size : 0,
      });
    } catch (err) {
      if (isErrorWithCode(err) && err.code === errorCodes.OPERATION_CANCELED) return;
      setError(err instanceof Error ? err.message : 'Direct send failed');
    }
  };

  const copySelected = () => {
    const text = joinCopiedMessages(selected);
    if (!text) {
      showToast('Nothing to copy');
      return;
    }
    Clipboard.setString(text);
    setSelectedIds([]);
    showToast(selected.length > 1 ? `Copied ${selected.length} messages` : 'Copied');
  };

  const startEdit = () => {
    const msg = selected[0];
    if (!msg?.content) return;
    setEditingId(msg.id);
    setDraft(msg.content);
    setSelectedIds([]);
  };

  const confirmDelete = async () => {
    const ids = selected.map(m => m.id);
    setDeleteOpen(false);
    setSelectedIds([]);
    try {
      const gone = await ghostDelete(ids);
      await persist(messages.filter(m => !gone.includes(m.id)));
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Delete failed');
    }
  };

  const addTime = async (ms: number) => {
    if (!local) return;
    setBusy(true);
    try {
      const res = await ghostApi.setExpiry(local.token, ms);
      setExtendOpen(false);
      if (res.expiresAt) {
        const iso = typeof res.expiresAt === 'string' ? res.expiresAt : new Date(res.expiresAt).toISOString();
        setExpiresAt(iso);
        await patchLocalGhostRoom(roomId, { expiresAt: iso });
        showToast('Time added');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not add time');
    } finally {
      setBusy(false);
    }
  };

  const endChat = async () => {
    if (!local) return;
    setBusy(true);
    try {
      await ghostApi.end(local.token);
    } catch {
      // wipe locally anyway
    }
    await wipeToHub();
  };

  const title = local?.localName || 'Ghost';

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      {selectionMode ? (
        <View style={styles.header}>
          <Pressable onPress={() => setSelectedIds([])} hitSlop={12} style={styles.iconBtn}>
            <CloseIcon color={G.text} size={18} />
          </Pressable>
          <Text style={styles.selCount}>{selectedIds.length} selected</Text>
          <Pressable onPress={copySelected} hitSlop={12} style={styles.iconBtn}>
            <CopyIcon color={G.text} size={20} />
          </Pressable>
          {canEdit ? (
            <Pressable onPress={startEdit} hitSlop={12}>
              <Text style={styles.link}>Edit</Text>
            </Pressable>
          ) : null}
          {canDelete ? (
            <Pressable onPress={() => setDeleteOpen(true)} hitSlop={12} style={styles.iconBtn}>
              <TrashIcon color={G.danger} size={20} />
            </Pressable>
          ) : null}
        </View>
      ) : (
        <View style={styles.header}>
          <Pressable onPress={onBack} hitSlop={12} style={styles.iconBtn}>
            <ChevronLeftIcon color={G.text} size={20} />
          </Pressable>
          <View style={{ flex: 1 }}>
            <View style={styles.nameRow}>
              <Text style={styles.name} numberOfLines={1}>
                {title}
              </Text>
              {peerInChat && !waiting ? <View style={styles.dot} /> : null}
            </View>
            <Text style={[styles.presence, peerTyping && { color: G.accent }]}>
              {waiting ? 'Waiting for them' : peerTyping ? 'typing…' : peerInChat ? 'Online' : 'Ghost chat'}
            </Text>
          </View>
          <Text style={styles.timerText}>{left}</Text>
          {local?.ordinal === 1 ? (
            <Pressable onPress={() => setExtendOpen(true)} hitSlop={8}>
              <Text style={styles.link}>Time</Text>
            </Pressable>
          ) : null}
        </View>
      )}

      {waiting ? (
        <View style={styles.wait}>
          <Text style={styles.waitTitle}>Share this code</Text>
          <Text style={styles.waitHint}>Only one person can join. They will not see this name.</Text>
          <View style={{ width: '100%', marginTop: 24 }}>
            <GhostPinBoxes digits={codeToDigits(joinCode)} readOnly />
          </View>
          {joinCode ? (
            <GhostButton
              title="Share"
              onPress={() => void Share.share({ message: joinCode })}
              style={{ marginTop: 24, alignSelf: 'stretch' }}
            />
          ) : null}
        </View>
      ) : (
        <KeyboardAvoidingView style={{ flex: 1 }} behavior="padding">
          <FlatList
            style={styles.list}
            inverted
            data={listData}
            keyExtractor={item => item.key}
            extraData={`${peerTyping}-${peerInChat}-${selectedIds.join(',')}`}
            keyboardShouldPersistTaps="handled"
            ListHeaderComponent={
              peerTyping ? (
                <View style={styles.typingBubble}>
                  <View style={styles.dotMini} />
                  <View style={styles.dotMini} />
                  <View style={styles.dotMini} />
                </View>
              ) : null
            }
            ListFooterComponent={
              <View style={styles.e2e}>
                <LockIcon color={G.mute} size={13} />
                <Text style={styles.e2eText}>
                  End-to-end encrypted. Only this phone and the other person can read it. Cached encrypted on this device.
                </Text>
              </View>
            }
            renderItem={({ item }) => {
              if (item.type === 'day') {
                return (
                  <View style={styles.day}>
                    <Text style={styles.dayText}>{item.label}</Text>
                  </View>
                );
              }
              const row = item.row;
              if (row.kind === 'system') {
                return <Text style={styles.system}>The other person joined</Text>;
              }
              const mine = row.senderMemberId === myIdRef.current;
              const selectedRow = selectedIds.includes(row.id);
              return (
                <Pressable
                  onPress={() => {
                    if (selectionMode) {
                      setSelectedIds(prev => (prev.includes(row.id) ? prev.filter(id => id !== row.id) : [...prev, row.id]));
                    }
                  }}
                  onLongPress={() => setSelectedIds(prev => (prev.length ? prev : [row.id]))}
                  delayLongPress={350}
                  style={[styles.bubbleRow, mine ? styles.right : styles.left, selectedRow && styles.bubbleSelected]}>
                  <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
                    <LinkedText
                      value={unwrapStoredText(row.content) || row.mediaName || 'Message'}
                      style={styles.bubbleText}
                      linkStyle={styles.bubbleLink}
                      linksEnabled={!selectionMode}
                    />
                    <View style={styles.meta}>
                      {row.editedAt ? <Text style={styles.edited}>edited</Text> : null}
                      <Text style={styles.metaText}>{clock(row.createdAt)}</Text>
                      {mine ? <ReceiptTicks status={row.status} size={12} onDark /> : null}
                    </View>
                  </View>
                </Pressable>
              );
            }}
          />
          {error ? <Text style={styles.error}>{error}</Text> : null}
          {editingId ? (
            <View style={styles.editBar}>
              <Text style={styles.editBarText}>Editing message</Text>
              <Pressable
                onPress={() => {
                  setEditingId(null);
                  setDraft('');
                }}>
                <Text style={styles.link}>Cancel</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.composer}>
            <Pressable onPress={() => void sendDirect()} hitSlop={8} style={styles.attachBtn}>
              <DirectIcon color={G.accent} size={22} />
            </Pressable>
            <TextInput
              style={styles.input}
              value={draft}
              onChangeText={emitTyping}
              placeholder="Message"
              placeholderTextColor={G.mute}
              keyboardType="default"
              autoCorrect
              multiline
            />
            <Pressable onPress={() => void send()} hitSlop={8} style={styles.sendBtn}>
              <SendIcon color="#0B1110" size={18} />
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      )}

      <Modal visible={extendOpen} transparent animationType="fade" onRequestClose={() => setExtendOpen(false)}>
        <View style={styles.sheetBg}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setExtendOpen(false)} />
          <View style={styles.sheet}>
            <GhostSheetHandle />
            <Text style={styles.sheetTitle}>Add time</Text>
            <Text style={styles.sheetHint}>Added to the time left, up to seven days from the start.</Text>
            <GhostDurationChips valueMs={addMs} onChange={setAddMs} />
            <GhostButton
              title={busy ? 'Adding…' : 'Add time'}
              onPress={() => void addTime(addMs)}
              loading={busy}
              style={{ marginTop: 20 }}
            />
            <Pressable onPress={() => void endChat()} style={styles.sheetItem}>
              <Text style={[styles.sheetItemText, { color: G.danger }]}>End and wipe now</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={deleteOpen} transparent animationType="fade" onRequestClose={() => setDeleteOpen(false)}>
        <View style={styles.sheetBg}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setDeleteOpen(false)} />
          <View style={styles.sheet}>
            <GhostSheetHandle />
            <Text style={styles.sheetTitle}>
              {selected.length > 1 ? `Delete ${selected.length} messages?` : 'Delete this message?'}
            </Text>
            <Text style={styles.sheetHint}>This removes it for both of you.</Text>
            <Pressable onPress={() => void confirmDelete()} style={styles.sheetItem}>
              <Text style={[styles.sheetItemText, { color: G.danger }]}>Delete</Text>
            </Pressable>
            <Pressable onPress={() => setDeleteOpen(false)} style={styles.sheetItem}>
              <Text style={[styles.sheetItemText, { color: G.secondary }]}>Cancel</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      <Modal visible={!!incoming} transparent animationType="fade">
        <View style={styles.sheetBg}>
          <View style={styles.sheet}>
            <GhostSheetHandle />
            <Text style={styles.sheetTitle}>Direct file</Text>
            <Text style={styles.sheetHint}>{incoming?.fileName}</Text>
            <GhostButton title="Accept" onPress={() => incoming && void acceptIncoming()} />
            <Pressable onPress={() => rejectIncoming()} style={styles.sheetItem}>
              <Text style={[styles.sheetItemText, { color: G.secondary }]}>Decline</Text>
            </Pressable>
          </View>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: G.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 52,
    paddingHorizontal: 20,
    paddingVertical: 8,
    gap: 8,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: G.border,
    backgroundColor: G.surface,
  },
  iconBtn: { width: 36, height: 36, alignItems: 'center', justifyContent: 'center' },
  nameRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  name: { color: G.text, fontSize: 17, fontWeight: '700', letterSpacing: -0.3, maxWidth: '72%' },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: G.success },
  presence: { color: G.mute, fontSize: 12, marginTop: 1 },
  link: { color: G.accent, fontSize: 14, fontWeight: '600', paddingHorizontal: 4 },
  timerText: { color: G.mute, fontSize: 12, fontWeight: '500', fontVariant: ['tabular-nums'] },
  selCount: { flex: 1, color: G.text, fontSize: 16, fontWeight: '700' },
  wait: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 28 },
  waitTitle: {
    color: G.text,
    fontSize: 28,
    fontWeight: '700',
    letterSpacing: -0.8,
    textAlign: 'center',
  },
  waitHint: { color: G.secondary, textAlign: 'center', marginTop: 8, fontSize: 15, lineHeight: 22 },
  list: { flex: 1, backgroundColor: G.wash, paddingHorizontal: 12 },
  e2e: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    alignSelf: 'center',
    maxWidth: '90%',
    backgroundColor: G.e2e,
    borderRadius: 999,
    paddingHorizontal: 16,
    paddingVertical: 10,
    marginVertical: 16,
  },
  e2eText: { color: G.e2eText, flex: 1, fontSize: 12.5, lineHeight: 17, fontWeight: '500' },
  day: {
    alignSelf: 'center',
    backgroundColor: G.day,
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 5,
    marginVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: G.border,
  },
  dayText: { color: G.secondary, fontSize: 12, fontWeight: '600', letterSpacing: 0.2 },
  system: { color: G.mute, textAlign: 'center', fontSize: 12, marginVertical: 8 },
  bubbleRow: { marginVertical: 2 },
  right: { alignItems: 'flex-end' },
  left: { alignItems: 'flex-start' },
  bubbleSelected: { opacity: 0.72 },
  bubble: { maxWidth: '80%', borderRadius: 16, paddingHorizontal: 12, paddingTop: 8, paddingBottom: 6 },
  bubbleMine: { backgroundColor: G.mine, borderBottomRightRadius: 4 },
  bubbleTheirs: { backgroundColor: G.theirs, borderBottomLeftRadius: 4 },
  bubbleText: { color: G.text, fontSize: 15, lineHeight: 21 },
  bubbleLink: { color: G.link, textDecorationLine: 'underline' },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', gap: 4, marginTop: 4 },
  metaText: { color: 'rgba(232,237,236,0.45)', fontSize: 11 },
  edited: { color: 'rgba(232,237,236,0.38)', fontSize: 11, fontStyle: 'italic' },
  typingBubble: {
    flexDirection: 'row',
    gap: 5,
    alignSelf: 'flex-start',
    backgroundColor: G.theirs,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    marginBottom: 6,
  },
  dotMini: { width: 6, height: 6, borderRadius: 3, backgroundColor: G.mute },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 20,
    paddingVertical: 12,
    gap: 8,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: G.border,
    backgroundColor: G.surface,
  },
  attachBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: G.surfaceLow,
  },
  sendBtn: {
    width: 52,
    height: 52,
    borderRadius: 26,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: G.accent,
  },
  input: {
    flex: 1,
    minHeight: 52,
    maxHeight: 120,
    backgroundColor: G.surface,
    borderWidth: 1,
    borderColor: G.border,
    borderRadius: radius.lg,
    paddingHorizontal: spacing.lg,
    paddingTop: 14,
    paddingBottom: 14,
    fontSize: 15,
    color: G.text,
  },
  error: { color: G.danger, textAlign: 'center', padding: 8, fontSize: 13 },
  editBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingVertical: 10,
    backgroundColor: G.accentDim,
  },
  editBarText: { color: G.accent, fontSize: 13, fontWeight: '600' },
  sheetBg: { flex: 1, backgroundColor: 'rgba(0,0,0,0.4)', justifyContent: 'flex-end' },
  sheet: {
    backgroundColor: G.surface,
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingHorizontal: spacing.lg,
    paddingTop: spacing.md,
    paddingBottom: 28,
  },
  sheetTitle: { color: G.text, fontSize: 20, fontWeight: '700', letterSpacing: -0.4, marginBottom: 8 },
  sheetHint: { color: G.secondary, fontSize: 14, lineHeight: 20, marginBottom: 16 },
  sheetItem: { paddingVertical: 15, paddingHorizontal: 8, borderRadius: radius.md },
  sheetItemText: { color: G.text, fontSize: 17, fontWeight: '600' },
});
