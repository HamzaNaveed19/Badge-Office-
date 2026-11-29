'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiFailure, signInUrl } from '@/lib/client/api';

export interface Loaded<T> {
  data?: T;
  /** In plain words, when the load did not work. */
  error?: string;
  loading: boolean;
  reload: () => void;
}

/**
 * Load something from the account once the page is on screen. A visitor whose
 * session has ended is sent to sign in and brought back to the same page.
 */
export function useLoad<T>(load: (signal: AbortSignal) => Promise<T>): Loaded<T> {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: true });
  const [tick, setTick] = useState(0);
  const loader = useRef(load);
  useEffect(() => {
    loader.current = load;
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    loader
      .current(controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setState({ data, loading: false });
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiFailure && err.signedOut) {
          window.location.assign(signInUrl());
          return;
        }
        setState({ loading: false, error: err instanceof ApiFailure ? err.message : 'This page could not load. Check your connection and try again.' });
      });
    return () => controller.abort();
  }, [tick]);

  const reload = useCallback(() => setTick((t) => t + 1), []);
  return { ...state, reload };
}
