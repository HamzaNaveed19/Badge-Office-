'use client';

import { useSyncExternalStore } from 'react';

const subscribe = () => () => undefined;

/**
 * False while the server-rendered HTML is being hydrated, true afterwards.
 * Components that read browser storage render only once this is true, so the
 * first client render always matches the server's.
 */
export function useHydrated(): boolean {
  return useSyncExternalStore(subscribe, () => true, () => false);
}

const CHOICE_EVENT = 'badge-office:choice';

function subscribeToChoices(notify: () => void): () => void {
  window.addEventListener('storage', notify);
  window.addEventListener(CHOICE_EVENT, notify);
  return () => {
    window.removeEventListener('storage', notify);
    window.removeEventListener(CHOICE_EVENT, notify);
  };
}

/**
 * A small preference kept in this browser, such as which view of a run to show.
 * The server and the first client render both use the fallback.
 */
export function useStoredChoice<T extends string>(key: string, fallback: T, allowed: readonly T[]): [T, (value: T) => void] {
  const read = (): T => {
    try {
      const raw = window.localStorage.getItem(key);
      return raw && (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
    } catch {
      return fallback;
    }
  };
  const value = useSyncExternalStore(subscribeToChoices, read, () => fallback);
  const set = (next: T) => {
    try {
      window.localStorage.setItem(key, next);
    } catch {
      /* storage unavailable: the choice lasts until the page reloads */
    }
    window.dispatchEvent(new Event(CHOICE_EVENT));
  };
  return [value, set];
}
