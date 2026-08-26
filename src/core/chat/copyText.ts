import { unwrapStoredText } from '../e2e/box';

export function textForCopy(message: {
  content?: string | null;
  mediaName?: string | null;
  deletedAt?: string | null;
}): string {
  if (message.deletedAt) return '';
  const text = String(unwrapStoredText(message.content) || '').trim();
  if (text) return text;
  return String(message.mediaName || '').trim();
}

export function joinCopiedMessages(
  messages: {
    createdAt: string;
    content?: string | null;
    mediaName?: string | null;
    deletedAt?: string | null;
  }[]
): string {
  return messages
    .slice()
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
    .map(textForCopy)
    .filter(Boolean)
    .join('\n');
}
