import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '../api/endpoints';
import { useSession } from '../state/SessionContext';
import {
  generatePhrase,
  keysFromPhrase,
  loadE2eStore,
  rotateLocalKeys,
  saveE2eStore,
  type StoredE2e,
} from './keys';
import { decryptForChat, encryptForChat, isE2ePayload, type E2ePayload, type PlainPayload } from './box';

type E2eStatus = 'loading' | 'setup' | 'restore' | 'ready';

type E2eContextValue = {
  status: E2eStatus;
  publicKey: string | null;
  pendingPhrase: string | null;
  beginSetup: () => string;
  confirmSetup: () => Promise<void>;
  restore: (phrase: string) => Promise<void>;
  rotate: () => Promise<string>;
  encryptChat: (plain: PlainPayload, theirPublicKey: string) => E2ePayload;
  decryptChat: (e2e: unknown, viewerIsSender: boolean) => PlainPayload | null;
};

const E2eContext = createContext<E2eContextValue | null>(null);

export function E2eProvider({ children }: { children: React.ReactNode }) {
  const { user } = useSession();
  const [status, setStatus] = useState<E2eStatus>('loading');
  const [store, setStore] = useState<StoredE2e | null>(null);
  const [pendingPhrase, setPendingPhrase] = useState<string | null>(null);

  useEffect(() => {
    if (!user) {
      setStore(null);
      setPendingPhrase(null);
      setStatus('loading');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const local = await loadE2eStore();
        if (cancelled) return;
        if (local) {
          setStore(local);
          setStatus('ready');
        }
        const remote = await api.getMyE2e();
        if (cancelled) return;
        if (local && remote.publicKey && local.current.publicKey === remote.publicKey) {
          return;
        }
        if (local && !remote.publicKey) {
          await api.putMyE2e(local.current.publicKey, false);
          return;
        }
        if (remote.publicKey && (!local || local.current.publicKey !== remote.publicKey)) {
          setStatus('restore');
          return;
        }
        if (!local) setStatus('setup');
      } catch {
        if (cancelled) return;
        const local = await loadE2eStore();
        if (local) {
          setStore(local);
          setStatus('ready');
        } else {
          setStatus('restore');
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [user]);

  const beginSetup = useCallback(() => {
    const { phrase, keys } = generatePhrase();
    setPendingPhrase(phrase);
    setStore({ current: keys, previous: [] });
    return phrase;
  }, []);

  const confirmSetup = useCallback(async () => {
    if (!store) throw new Error('Create a phrase first');
    await saveE2eStore(store);
    await api.putMyE2e(store.current.publicKey, false);
    setPendingPhrase(null);
    setStatus('ready');
  }, [store]);

  const restore = useCallback(async (phrase: string) => {
    const keys = keysFromPhrase(phrase);
    const remote = await api.getMyE2e();
    if (remote.publicKey && remote.publicKey !== keys.publicKey) {
      throw new Error('That phrase does not match this account');
    }
    const next = await rotateLocalKeys(keys);
    if (!remote.publicKey) await api.putMyE2e(keys.publicKey, false);
    setStore(next);
    setPendingPhrase(null);
    setStatus('ready');
  }, []);

  const rotate = useCallback(async () => {
    const { phrase, keys } = generatePhrase();
    const next = await rotateLocalKeys(keys);
    await api.putMyE2e(keys.publicKey, true);
    setStore(next);
    setPendingPhrase(phrase);
    return phrase;
  }, []);

  const encryptChat = useCallback(
    (plain: PlainPayload, theirPublicKey: string) => {
      if (!store) throw new Error('Unlock your recovery phrase first');
      if (!theirPublicKey) throw new Error('This person has not set up encryption yet');
      return encryptForChat(plain, store.current, theirPublicKey);
    },
    [store]
  );

  const decryptChat = useCallback(
    (e2e: unknown, viewerIsSender: boolean) => {
      if (!store || !isE2ePayload(e2e)) return null;
      return decryptForChat(e2e, store, viewerIsSender);
    },
    [store]
  );

  const value = useMemo(
    () => ({
      status,
      publicKey: store?.current.publicKey || null,
      pendingPhrase,
      beginSetup,
      confirmSetup,
      restore,
      rotate,
      encryptChat,
      decryptChat,
    }),
    [status, store, pendingPhrase, beginSetup, confirmSetup, restore, rotate, encryptChat, decryptChat]
  );

  return <E2eContext.Provider value={value}>{children}</E2eContext.Provider>;
}

export function useE2e(): E2eContextValue {
  const ctx = useContext(E2eContext);
  if (!ctx) throw new Error('useE2e must be used inside E2eProvider');
  return ctx;
}
