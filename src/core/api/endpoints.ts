import { API_URL } from './config';
import { request, requestSilent, uploadFormData } from './client';
import type { DeviceInfoPayload } from '../deviceInfo';

export type AuthUser = { id: string; username: string };

export type AuthTokensResponse = {
  user: AuthUser;
  accessToken: string;
  refreshToken: string;
};

export type SignupResponse = {
  userId: string;
  message: string;
};

export type LoginSuccess = AuthTokensResponse & { needsApproval?: false; otpRequired?: false };
export type LoginNeedsApproval = { needsApproval: true; message: string };
export type LoginOtpRequired = {
  otpRequired: true;
  message: string;
  emailMasked: string;
  cooldownSeconds?: number;
};
export type LoginResponse = LoginSuccess | LoginNeedsApproval | LoginOtpRequired;

export type FriendRequestsResponse = {
  incoming: { id: string; fromUsername: string; createdAt: string }[];
  outgoing: { id: string; toUsername: string; createdAt: string }[];
};

export type ConversationSummary = {
  id: string;
  otherUsername: string | null;
  otherUserId?: string | null;
  unreadCount?: number;
  lastMessageAt: string | null;
  lastMessage: {
    id?: string;
    type?: MessageType;
    content: string | null;
    mediaUrl?: string | null;
    mediaName?: string | null;
    senderId: string;
    createdAt: string;
    status?: MessageStatus;
  } | null;
};

export type MessageType = 'text' | 'image' | 'file' | 'video';
export type MessageStatus = 'sent' | 'delivered' | 'seen';

export type ChatMessage = {
  id: string;
  conversationId: string;
  senderId: string;
  type: MessageType;
  content: string | null;
  mediaUrl: string | null;
  mediaName: string | null;
  mediaMimeType: string | null;
  status: MessageStatus;
  clientMsgId: string | null;
  createdAt: string;
  editedAt?: string | null;
  deletedAt?: string | null;
  canDeleteForEveryone?: boolean;
};

export type DeleteMessageScope = 'me' | 'everyone';

export type DeleteMessageResponse =
  | ChatMessage
  | { id: string; hidden: true; conversationId: string };

export type PresenceResponse = {
  userId?: string;
  online: boolean;
  lastSeenAt: string | null;
};

export type MediaUploadResponse = {
  mediaUrl: string;
  mediaName: string;
  mediaMimeType: string;
};

export type DeviceRecord = {
  id: string;
  deviceId: string;
  deviceName: string | null;
  modelName: string | null;
  osType: string | null;
  osVersion: string | null;
  lastUsedAt: string | null;
  lastKnownIP: string | null;
  approvedAt: string | null;
  createdAt: string;
  current: boolean;
};

export type SendMessagePayload = {
  conversationId: string;
  type: MessageType;
  content?: string | null;
  mediaUrl?: string | null;
  mediaName?: string | null;
  mediaMimeType?: string | null;
  clientMsgId: string;
};

export type BlockedUser = {
  id: string;
  username: string | null;
  createdAt: string;
};

export type NotificationType = 'device_approved' | 'device_rejected' | 'device_pending' | 'generic';

export type UserNotification = {
  id: string;
  type: NotificationType;
  title: string;
  body: string;
  meta: Record<string, unknown>;
  readAt: string | null;
  createdAt: string;
};

// --- auth (no token attached) ---

async function publicPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${API_URL}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    const err = new Error((json && json.error) || `Request failed (${res.status})`) as Error & {
      status?: number;
      retryAfter?: number;
    };
    err.status = res.status;
    if (json && typeof json.retryAfter === 'number') err.retryAfter = json.retryAfter;
    throw err;
  }
  return json as T;
}

export const api = {
  signup: (
    data: {
      username: string;
      email: string;
      password: string;
      confirmPassword?: string;
      deviceId: string;
    }
  ) => publicPost<SignupResponse>('/auth/signup', data),

  login: (
    data: {
      emailOrUsername: string;
      password: string;
    } & Partial<DeviceInfoPayload> & { deviceId: string }
  ) => publicPost<LoginResponse>('/auth/login', data),

  resendLoginOtp: (data: { emailOrUsername: string; password: string }) =>
    publicPost<LoginOtpRequired>('/auth/resend-login-otp', data),

  verifyLoginOtp: (
    data: {
      emailOrUsername: string;
      password: string;
      otp: string;
    } & Partial<DeviceInfoPayload> & { deviceId: string }
  ) => publicPost<LoginResponse>('/auth/verify-login-otp', data),

  sendVerificationEmail: (email: string) =>
    publicPost<{ message: string; cooldownSeconds?: number }>('/auth/send-verification-email', {
      email,
    }),

  logout: (refreshToken: string) => publicPost<{ ok: boolean }>('/auth/logout', { refreshToken }),

  checkUsername: async (u: string): Promise<{ available: boolean }> => {
    const res = await fetch(`${API_URL}/auth/check-username?u=${encodeURIComponent(u)}`);
    return res.json();
  },

  // --- authenticated ---

  searchUsers: (q: string) =>
    request<{ username: string }[]>('GET', `/users/search?q=${encodeURIComponent(q)}`),

  getUserProfile: (username: string) =>
    request<{ username: string }>('GET', `/users/profile/${encodeURIComponent(username)}`),

  getPresence: (username: string) =>
    request<PresenceResponse>('GET', `/users/presence/${encodeURIComponent(username)}`),

  sendFriendRequest: (toUsername: string) =>
    request<{ id: string }>('POST', '/friend-requests', { toUsername }),

  getFriendRequests: () => request<FriendRequestsResponse>('GET', '/friend-requests'),

  acceptFriendRequest: (id: string) =>
    request<{ ok: boolean; conversationId: string }>('POST', `/friend-requests/${id}/accept`),

  rejectFriendRequest: (id: string) =>
    request<{ ok: boolean }>('POST', `/friend-requests/${id}/reject`),

  getFriends: () => request<{ username: string }[]>('GET', '/friends'),

  unfriend: (username: string) =>
    request<{ ok: boolean }>('DELETE', `/friends/${encodeURIComponent(username)}`),

  getConversations: () => request<ConversationSummary[]>('GET', '/conversations'),

  getIceServers: () => request<{ iceServers: { urls: string | string[]; username?: string; credential?: string }[] }>(
    'GET',
    '/p2p/ice-servers'
  ),

  sendMessageRest: (payload: SendMessagePayload) =>
    request<ChatMessage>('POST', '/messages', payload),

  markDeliveredRest: (messageId: string) =>
    request<ChatMessage>('POST', `/messages/${messageId}/delivered`),

  markSeenRest: (body: {
    messageId?: string;
    conversationId?: string;
    messageIds?: string[];
  }) => request<{ messages: ChatMessage[] }>('POST', '/messages/seen', body),

  getMessages: (conversationId: string, opts: { before?: string; limit?: number } = {}) => {
    const params = new URLSearchParams();
    if (opts.before) params.set('before', opts.before);
    if (opts.limit) params.set('limit', String(opts.limit));
    const qs = params.toString();
    return request<ChatMessage[]>(
      'GET',
      `/conversations/${conversationId}/messages${qs ? `?${qs}` : ''}`
    );
  },

  uploadMedia: (
    file: {
      uri: string;
      name: string;
      type: string;
    },
    conversationId?: string,
    onProgress?: (ratio: number) => void
  ) => {
    const form = new FormData();
    form.append('file', {
      uri: file.uri,
      name: file.name,
      type: file.type,
    } as unknown as Blob);
    if (conversationId) form.append('conversationId', conversationId);
    return uploadFormData<MediaUploadResponse & { mediaKind?: string }>(
      '/media/upload',
      form,
      onProgress
    );
  },

  getDevices: () => request<DeviceRecord[]>('GET', '/user/devices'),

  revokeDevice: (deviceId: string) =>
    request<{ ok: boolean }>('DELETE', `/user/devices/${encodeURIComponent(deviceId)}`),

  // --- blocks ---

  blockUser: (username: string) => request<{ ok: boolean; username: string }>('POST', '/blocks', { username }),

  listBlocks: () => request<BlockedUser[]>('GET', '/blocks'),

  unblockUser: (username: string) =>
    request<{ ok: boolean }>('DELETE', `/blocks/${encodeURIComponent(username)}`),

  // --- chat: edit/delete/clear/search ---

  editMessage: (messageId: string, content: string) =>
    request<ChatMessage>('PATCH', `/messages/${messageId}`, { content }),

  deleteMessage: (messageId: string, scope: DeleteMessageScope = 'me') =>
    request<DeleteMessageResponse>('DELETE', `/messages/${messageId}?scope=${scope}`),

  hideMessages: (messageIds: string[]) =>
    request<{ ok: boolean; count: number }>('POST', '/messages/hide', { messageIds }),

  clearConversation: (conversationId: string) =>
    request<{ ok: boolean; clearedAt: string }>('POST', `/conversations/${conversationId}/clear`),

  searchMessages: (conversationId: string, q: string) =>
    request<ChatMessage[]>(
      'GET',
      `/conversations/${conversationId}/search?q=${encodeURIComponent(q)}`
    ),

  // --- session / notifications ---

  checkSession: () => request<{ ok: boolean }>('GET', '/user/session'),

  listNotifications: () => request<UserNotification[]>('GET', '/user/notifications'),

  markNotificationsRead: (ids?: string[]) =>
    request<{ ok: boolean }>('POST', '/user/notifications/read', ids ? { ids } : {}),

  registerFcmToken: (token: string, hardwareId?: string) =>
    requestSilent<{ ok: boolean }>('POST', '/user/fcm-token', {
      token,
      ...(hardwareId ? { hardwareId } : {}),
    }),

  reportFcmDebug: (stage: string, error?: string) =>
    requestSilent<{ ok: boolean }>('POST', '/user/fcm-debug', { stage, error: error || '' }),
};
