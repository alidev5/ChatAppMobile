export type MessagingStatus = {
  canMessage: boolean;
  friends: boolean;
  blockedByMe: boolean;
  blockedByThem: boolean;
};

const cache = new Map<string, MessagingStatus>();

function key(username: string) {
  return String(username || '').trim().toLowerCase();
}

export function getCachedMessaging(username: string): MessagingStatus | null {
  return cache.get(key(username)) ?? null;
}

export function setCachedMessaging(username: string, status: MessagingStatus) {
  cache.set(key(username), status);
}

export function composerNoticeFor(status: MessagingStatus): string | null {
  if (status.canMessage) return null;
  if (status.blockedByMe) return 'You blocked this person. Messaging is turned off.';
  if (status.blockedByThem) return "You can't message this person.";
  return "You're no longer connected, so you can't send messages.";
}
