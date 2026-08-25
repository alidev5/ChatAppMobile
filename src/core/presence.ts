import { useEffect, useState } from 'react';
import { api } from './api/endpoints';
import { onPresence } from './socket';
import { usePrivacy } from './privacy';

export function usePeerPresence(otherUserId?: string | null, otherUsername?: string) {
  const { hideOnline, hideLastSeen } = usePrivacy();
  const [online, setOnline] = useState(false);
  const [lastSeenAt, setLastSeenAt] = useState<string | null>(null);
  const [peerUserId, setPeerUserId] = useState<string | null>(otherUserId || null);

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
  }, [otherUsername, hideOnline, hideLastSeen]);

  useEffect(() => {
    const id = peerUserId ? String(peerUserId) : '';
    if (!id) return;
    return onPresence(
      data => {
        if (String(data.userId) !== id) return;
        setOnline(true);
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
    lastSeenAt: hideLastSeen ? null : lastSeenAt,
    peerUserId,
  };
}
