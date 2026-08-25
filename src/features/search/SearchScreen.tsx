import React, { useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { api } from '../../core/api/endpoints';
import { Avatar, Button, EmptyState } from '../../components/ui';
import { SearchIcon } from '../../components/icons';
import { radius, spacing, type ColorTokens, makeTypography } from '../../theme';
import { useColors, useThemedStyles } from '../../ThemeContext';

type ResultState = 'none' | 'sent' | 'sending' | 'error';

export function SearchScreen() {
  const colors = useColors();
  const styles = useThemedStyles(makeStyles);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<{ username: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [requestState, setRequestState] = useState<Record<string, ResultState>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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
    } catch (err) {
      setRequestState(prev => ({ ...prev, [username]: 'none' }));
      setNotice(err instanceof Error ? err.message : 'Could not send request');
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
          const state = requestState[item.username] || 'none';
          return (
            <View style={styles.row}>
              <Avatar name={item.username} />
              <Text style={styles.username}>{item.username}</Text>
              {state === 'sent' ? (
                <View style={styles.sentBadge}>
                  <Text style={styles.sentBadgeText}>Request sent</Text>
                </View>
              ) : (
                <Button
                  title="Add"
                  small
                  variant="secondary"
                  loading={state === 'sending'}
                  onPress={() => sendRequest(item.username)}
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
