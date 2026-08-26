import { API_URL } from '../api/config';
import type { E2eWire } from '../api/endpoints';

export type GhostRoomInfo = {
  id: string;
  maxMembers: number;
  expiresAt: string;
  createdAt: string;
  closed?: boolean;
  memberCount?: number;
  joinCode?: string;
};

export type GhostMemberInfo = {
  memberId: string;
  ordinal: number;
  publicKey: string;
  joinedAt: string;
};

export type GhostMessage = {
  id: string;
  roomId: string;
  senderMemberId: string;
  kind: 'text' | 'system';
  e2e?: E2eWire | null;
  system?: { event: string; ordinal?: number } | null;
  status?: 'sent' | 'delivered' | 'seen';
  editedAt?: string | null;
  createdAt: string;
};

export type GhostSession = {
  room: GhostRoomInfo;
  me: GhostMemberInfo;
  other: GhostMemberInfo | null;
  messages: GhostMessage[];
};

export type GhostCreateResult = GhostRoomInfo & {
  memberId: string;
  ordinal: number;
  token: string;
  joinCode: string;
};

export type GhostJoinResult = {
  room: GhostRoomInfo;
  memberId: string;
  ordinal: number;
  token: string;
  otherPublicKey: string | null;
  otherMemberId: string | null;
  otherOrdinal: number | null;
  joinedAt: string;
  joinEvent: GhostMessage;
};

class GhostApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

async function ghostFetch<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string
): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = `Ghost ${token}`;
  const res = await fetch(`${API_URL}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new GhostApiError(res.status, (json && json.error) || 'Ghost request failed');
  }
  return json as T;
}

export const ghostApi = {
  ice: () => ghostFetch<{ iceServers: unknown[] }>('GET', '/ghost/ice'),
  create: (data: { creatorHash: string; publicKey: string; durationMs: number }) =>
    ghostFetch<GhostCreateResult>('POST', '/ghost/rooms', data),
  join: (data: { code: string; publicKey: string }) =>
    ghostFetch<GhostJoinResult>('POST', '/ghost/join', data),
  mine: (creatorHash: string) =>
    ghostFetch<GhostRoomInfo[]>(
      'GET',
      `/ghost/mine?creatorHash=${encodeURIComponent(creatorHash)}`
    ),
  session: (token: string, after?: string) =>
    ghostFetch<GhostSession>(
      'GET',
      `/ghost/session${after ? `?after=${encodeURIComponent(after)}` : ''}`,
      undefined,
      token
    ),
  setExpiry: (token: string, durationMs: number) =>
    ghostFetch<{ ended?: boolean; expiresAt?: string }>(
      'PATCH',
      '/ghost/expiry',
      { durationMs },
      token
    ),
  end: (token: string) => ghostFetch<{ ended: boolean }>('POST', '/ghost/end', {}, token),
};

export { GhostApiError };
