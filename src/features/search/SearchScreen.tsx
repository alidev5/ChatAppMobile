import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { api } from '../../core/api/endpoints';
import type { ConversationSummary } from '../../core/api/endpoints';
import { useChat } from '../../core/state/ChatContext';
import { useSession } from '../../core/state/SessionContext';
import { writeGateFromDb } from '../../core/chat/messagingGate';
import { loadAccountCache, saveAccountCache } from '../../core/offline/localDb';
import { onFriendLive } from '../../core/socket';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { SearchIcon } from '../../components/icons';
import { useToast } from '../../components/Toast';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

type ResultState = 'none' | 'sent' | 'sending' | 'error';

export function SearchScreen({
  onOpenConversation,
}: {
  onOpenConversation: (conversation: ConversationSummary) => void;
}) {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  const { openConversationWith } = useChat();
  const { showToast } = useToast();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ username: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [requestState, setRequestState] = useState<Record<string, ResultState>>({});
  const [friends, setFriends] = useState<Set<string>>(new Set());
  const [outgoing, setOutgoing] = useState<Set<string>>(new Set());
  const [incomingByUser, setIncomingByUser] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [actioning, setActioning] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const loadRelations = useCallback(async () => {
    try {
      const [reqs, frs] = await Promise.all([api.getFriendRequests(), api.getFriends()]);
      setFriends(new Set(frs.map(f => f.username)));
      setOutgoing(new Set(reqs.outgoing.map(r => r.toUsername)));
      setIncomingByUser(
        Object.fromEntries(reqs.incoming.map(r => [r.fromUsername, r.id] as const))
      );
      if (user) {
        const prev = await loadAccountCache(user.id);
        await saveAccountCache(user.id, {
          friends: frs,
          requests: reqs,
          blocks: prev?.blocks || [],
        });
      }
    } catch {
      if (!user) return;
      const cached = await loadAccountCache(user.id);
      if (!cached) return;
      setFriends(new Set(cached.friends.map(f => f.username)));
      setOutgoing(new Set(cached.requests.outgoing.map(r => r.toUsername)));
      setIncomingByUser(
        Object.fromEntries(cached.requests.incoming.map(r => [r.fromUsername, r.id] as const))
      );
    }
  }, [user]);

  useEffect(() => {
    void loadRelations();
  }, [loadRelations]);

  useEffect(() => {
    return onFriendLive(() => {
      void loadRelations();
    });
  }, [loadRelations]);

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      try {
        const found = await api.searchUsers(q);
        setResults(found);
      } catch {
        setResults([]);
      } finally {
        setLoading(false);
      }
    }, 350);
    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query]);

  const sendRequest = async (username: string) => {
    setNotice(null);
    setRequestState(prev => ({ ...prev, [username]: 'sending' }));
    try {
      await api.sendFriendRequest(username);
      setRequestState(prev => ({ ...prev, [username]: 'sent' }));
      setOutgoing(prev => new Set(prev).add(username));
    } catch (err) {
      setRequestState(prev => ({ ...prev, [username]: 'none' }));
      setNotice(err instanceof Error ? err.message : 'Could not send request');
    }
  };

  const acceptIncoming = async (username: string) => {
    const id = incomingByUser[username];
    if (!id) return;
    setActioning(`accept:${username}`);
    try {
      await api.acceptFriendRequest(id);
      setFriends(prev => new Set(prev).add(username));
      if (user) {
        await writeGateFromDb(user.id, {
          username,
          canMessage: true,
          friends: true,
          blockedByMe: false,
          blockedByThem: false,
        });
      }
      setIncomingByUser(prev => {
        const next = { ...prev };
        delete next[username];
        return next;
      });
    } catch (err) {
      showToast(
        'Could not accept',
        err instanceof Error ? err.message : 'Try again',
        'danger'
      );
    } finally {
      setActioning(null);
    }
  };

  const openFriendChat = async (username: string) => {
    setActioning(`chat:${username}`);
    try {
      const conversation = await openConversationWith(username);
      onOpenConversation(conversation);
    } catch (err) {
      showToast(
        'Could not open chat',
        err instanceof Error ? err.message : 'Try again',
        'danger'
      );
    } finally {
      setActioning(null);
    }
  };

  return (
    <View style={styles.container}>
      <View style={styles.searchWrap}>
        <SearchIcon color={colors.textMuted} size={18} />
        <TextInput
          style={styles.searchInput}
          value={query}
          onChangeText={setQuery}
          placeholder="Search by username"
          placeholderTextColor={colors.textMuted}
          autoCapitalize="none"
          autoCorrect={false}
        />
        {loading ? <ActivityIndicator size="small" color={colors.textMuted} /> : null}
      </View>

      {notice ? (
        <View style={styles.noticeBanner}>
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}

      <FlatList
        data={results}
        keyExtractor={item => item.username}
        contentContainerStyle={{ paddingBottom: spacing.xxl }}
        keyboardShouldPersistTaps="handled"
        ListEmptyComponent={
          query.trim().length >= 2 && !loading ? (
            <EmptyState
              icon={<SearchIcon color={colors.primary} size={30} />}
              title="No users found"
              subtitle={`Nobody matches "${query.trim()}". Check the spelling and try again.`}
            />
          ) : (
            <EmptyState
              icon={<SearchIcon color={colors.primary} size={30} />}
              title="Find your friends"
              subtitle="Type at least 2 characters of a username to search."
            />
          )
        }
        renderItem={({ item }) => {
          const name = item.username;
          const state = requestState[name] || 'none';
          const isFriend = friends.has(name);
          const isOutgoing = outgoing.has(name) || state === 'sent';
          const incomingId = incomingByUser[name];
          return (
            <View style={styles.row}>
              <Avatar name={name} />
              <Text style={styles.username}>{name}</Text>
              {isFriend ? (
                <Button
                  title="Message"
                  small
                  variant="secondary"
                  loading={actioning === `chat:${name}`}
                  onPress={() => void openFriendChat(name)}
                />
              ) : incomingId ? (
                <Button
                  title="Accept"
                  small
                  loading={actioning === `accept:${name}`}
                  onPress={() => void acceptIncoming(name)}
                />
              ) : isOutgoing ? (
                <View style={styles.sentBadge}>
                  <Text style={styles.sentBadgeText}>Requested</Text>
                </View>
              ) : (
                <Button
                  title="Add"
                  small
                  variant="secondary"
                  loading={state === 'sending'}
                  onPress={() => sendRequest(name)}
                />
              )}
            </View>
          );
        }}
      />
    </View>
  );
}

function makeStyles(c: ColorTokens) {
  const typo = makeTypography(c);
  return StyleSheet.create({
    container: {
      flex: 1,
      paddingHorizontal: 20,
      backgroundColor: c.background,
    },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: 1,
      borderColor: c.border,
      paddingHorizontal: spacing.lg,
      marginTop: spacing.sm,
      marginBottom: spacing.md,
      gap: spacing.sm,
      height: 52,
    },
    searchInput: {
      flex: 1,
      height: 52,
      fontSize: 15,
      color: c.textPrimary,
    },
    noticeBanner: {
      backgroundColor: c.dangerSoft,
      borderRadius: 10,
      padding: spacing.md,
      marginBottom: spacing.sm,
    },
    noticeText: {
      color: c.danger,
      fontSize: 13,
      fontWeight: '500',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: c.surface,
      borderRadius: radius.lg,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: c.border,
      padding: spacing.md,
      marginTop: spacing.sm,
      gap: spacing.md,
    },
    username: {
      ...typo.subheading,
      flex: 1,
    },
    sentBadge: {
      backgroundColor: c.successSoft,
      paddingHorizontal: spacing.md,
      paddingVertical: spacing.sm - 1,
      borderRadius: radius.full,
    },
    sentBadgeText: {
      color: c.success,
      fontSize: 13,
      fontWeight: '600',
    },
  });
}
