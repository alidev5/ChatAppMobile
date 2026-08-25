import { AppState } from 'react-native';

/** Conversation currently on screen in the foreground. Null if not reading a chat. */
let readingChatId: string | null = null;

export function setReadingChat(conversationId: string | null) {
  readingChatId = conversationId;
}

export function getReadingChat(): string | null {
  return readingChatId;
}

/** Blue ticks only while this thread is visible and the app is in the foreground. */
export function canMarkSeen(conversationId: string): boolean {
  return AppState.currentState === 'active' && readingChatId === conversationId;
}
