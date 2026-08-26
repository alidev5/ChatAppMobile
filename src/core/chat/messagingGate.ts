import { loadAccountCache, saveAccountCache, type CachedAccount } from '../offline/localDb';
import type { MessagingStatus } from '../api/endpoints';

export type MessagingGate = {
  canMessage: boolean;
  blockedByMe: boolean;
  blockedByThem: boolean;
};

const memory = new Map<string, MessagingGate>();
const gateWatchers = new Set<(username: string, gate: MessagingGate) => void>();

export function watchMessagingGate(fn: (username: string, gate: MessagingGate) => void): () => void {
  gateWatchers.add(fn);
  return () => {
    gateWatchers.delete(fn);
  };
}

function notifyGateWatchers(username: string, gate: MessagingGate) {
  gateWatchers.forEach(fn => fn(username, gate));
}

function key(userId: string, username: string) {
  return `${userId}:${String(username).trim().toLowerCase()}`;
}

function toGate(status: Pick<MessagingStatus, 'canMessage' | 'blockedByMe' | 'blockedByThem'>): MessagingGate {
  return {
    canMessage: !!status.canMessage,
    blockedByMe: !!status.blockedByMe,
    blockedByThem: !!status.blockedByThem,
  };
}

export function getCachedGate(userId: string | undefined, username: string): MessagingGate | null {
  if (!userId || !username) return null;
  return memory.get(key(userId, username)) || null;
}

function putCachedGate(userId: string, username: string, gate: MessagingGate) {
  if (!userId || !username) return;
  memory.set(key(userId, username), gate);
  notifyGateWatchers(username, gate);
}

export function composerNoticeFor(gate: MessagingGate): string | null {
  if (gate.canMessage) return null;
  if (gate.blockedByMe && gate.blockedByThem) {
    return 'You blocked this person. They also blocked you, so messaging stays off until both of you unblock.';
  }
  if (gate.blockedByMe) return 'You blocked this person. Messaging is turned off.';
  if (gate.blockedByThem) return "You can't message this person.";
  return "You're no longer connected, so you can't send messages.";
}

export function hydrateMessagingCache(userId: string, account: CachedAccount) {
  for (const [name, gate] of Object.entries(account.messaging || {})) {
    if (!gate || typeof gate.canMessage !== 'boolean') continue;
    putCachedGate(userId, name, toGate(gate));
  }
}

/** Replace local gates with a fresh database snapshot. */
export async function replaceMessagingCacheFromDb(
  userId: string,
  gates: MessagingStatus[],
  account?: { friends?: CachedAccount['friends']; requests?: CachedAccount['requests']; blocks?: CachedAccount['blocks'] }
): Promise<void> {
  const prefix = `${userId}:`;
  for (const k of [...memory.keys()]) {
    if (k.startsWith(prefix)) memory.delete(k);
  }
  const messaging: Record<string, MessagingGate> = {};
  for (const row of gates) {
    if (!row?.username) continue;
    const gate = toGate(row);
    putCachedGate(userId, row.username, gate);
    messaging[String(row.username).trim().toLowerCase()] = gate;
  }
  const prev = account
    ? {
        friends: account.friends || [],
        requests: account.requests || { incoming: [], outgoing: [] },
        blocks: account.blocks || [],
      }
    : (await loadAccountCache(userId)) || {
        friends: [],
        requests: { incoming: [], outgoing: [] },
        blocks: [],
      };
  await saveAccountCache(userId, {
    friends: prev.friends,
    requests: prev.requests,
    blocks: prev.blocks,
    messaging,
  });
}

/** Write one peer's gate after a DB mutation (block / unblock / unfriend). */
export async function writeGateFromDb(userId: string, status: MessagingStatus): Promise<MessagingGate> {
  const gate = toGate(status);
  putCachedGate(userId, status.username, gate);
  const prev = await loadAccountCache(userId);
  const name = String(status.username).trim().toLowerCase();
  await saveAccountCache(userId, {
    friends: prev?.friends || [],
    requests: prev?.requests || { incoming: [], outgoing: [] },
    blocks: prev?.blocks || [],
    messaging: { ...(prev?.messaging || {}), [name]: gate },
  });
  return gate;
}
