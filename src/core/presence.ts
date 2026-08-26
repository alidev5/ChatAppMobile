import { useEffect, useState } from 'react';
import { api } from './api/endpoints';
import { onPresence } from './socket';
import { useHideLastSeen, useHideOnline } from './privacy';

export function usePeerPresence(otherUserId?: string | null, otherUsername?: string) {
  const [online, setOnline] = useState(false);
  const [reachable, setReachable] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null);
  const [peerUserId, setPeerUserId] = useState<string | null>(otherUserId || null);
  const hideOnline = useHideOnline();
  const hideLastSeen = useHideLastSeen();

  useEffect(() => {
    setPeerUserId(otherUserId || null);
  }, [otherUserId]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      if (!otherUsername) return;
      try {
        const p = await api.getPresence(otherUsername);
        if (cancelled) return;
        setOnline(!!p.online);
        setReachable(p.reachable === true || (!!p.online && p.reachable !== false));
        setLastSeenAt(p.lastSeenAt || null);
        if (p.userId) setPeerUserId(String(p.userId));
      } catch {
        // keep last known
      }
    };
    load().catch(() => {});
    const interval = setInterval(() => {
      load().catch(() => {});
    }, 30000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, [otherUsername]);

  useEffect(() => {
    const id = peerUserId ? String(peerUserId) : '';
    if (!id) return;
    return onPresence(
      data => {
        if (String(data.userId) !== id) return;
        setOnline(true);
        setReachable(true);
      },
      data => {
        if (String(data.userId) !== id) return;
        setOnline(false);
        setLastSeenAt(data.lastSeenAt || null);
      }
    );
  }, [peerUserId]);

  return {
    online: hideOnline ? false : online,
    reachable,
    lastSeenAt: hideLastSeen ? null : lastSeenAt,
    peerUserId,
  };
}
