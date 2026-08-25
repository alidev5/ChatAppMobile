import { useEffect, useState } from 'react';
import { api, type PrivacySettings } from './api/endpoints';

const DEFAULT_PRIVACY: PrivacySettings = {
  hideLastSeen: false,
  hideOnline: false,
  hideReadReceipts: false,
  hidePresence: false,
};

let privacy: PrivacySettings = { ...DEFAULT_PRIVACY };
const listeners = new Set<(value: PrivacySettings) => void>();

function normalize(next: Partial<PrivacySettings>): PrivacySettings {
  const hideLastSeen =
    typeof next.hideLastSeen === 'boolean' ? next.hideLastSeen : !!next.hidePresence;
  const hideOnline = typeof next.hideOnline === 'boolean' ? next.hideOnline : !!next.hidePresence;
  return {
    hideLastSeen,
    hideOnline,
    hideReadReceipts: !!next.hideReadReceipts,
    hidePresence: hideLastSeen && hideOnline,
  };
}

function flagsEqual(a: PrivacySettings, b: PrivacySettings) {
  return (
    a.hideLastSeen === b.hideLastSeen &&
    a.hideOnline === b.hideOnline &&
    a.hideReadReceipts === b.hideReadReceipts
  );
}

function setLocal(next: Partial<PrivacySettings>) {
  const merged = normalize({ ...privacy, ...next });
  if (flagsEqual(privacy, merged)) return;
  privacy = merged;
  listeners.forEach(fn => fn(privacy));
}

export function getPrivacy(): PrivacySettings {
  return privacy;
}

export function subscribePrivacy(fn: (value: PrivacySettings) => void): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function applyPrivacyUpdate(next: Partial<PrivacySettings>) {
  setLocal(next);
}

export function resetPrivacy() {
  setLocal(DEFAULT_PRIVACY);
}

export async function loadPrivacy(): Promise<PrivacySettings> {
  const p = await api.getPrivacy();
  setLocal(p);
  return privacy;
}

export async function updatePrivacy(patch: Partial<PrivacySettings>): Promise<PrivacySettings> {
  const prev = { ...privacy };
  setLocal(patch);
  try {
    const p = await api.updatePrivacy(patch);
    setLocal(p);
    return privacy;
  } catch (err) {
    setLocal(prev);
    throw err;
  }
}

export function usePrivacy(): PrivacySettings {
  const [value, setValue] = useState(privacy);
  useEffect(() => subscribePrivacy(setValue), []);
  return value;
}

export function useHideOnline(): boolean {
  return usePrivacy().hideOnline;
}

export function useHideLastSeen(): boolean {
  return usePrivacy().hideLastSeen;
}

export function useHideReadReceipts(): boolean {
  return usePrivacy().hideReadReceipts;
}
