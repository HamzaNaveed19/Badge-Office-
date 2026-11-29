'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { HealthOutput } from '@/lib/agents/protocol';
import { cx } from '../ui';

/** Health of the deployment, read once from /api/health and shared with every page (FR-107). */

interface HealthState {
  health?: HealthOutput;
  loading: boolean;
  refresh: () => void;
}

const HealthContext = createContext<HealthState>({ loading: true, refresh: () => undefined });

export function HealthProvider({ children }: { children: ReactNode }) {
  const [health, setHealth] = useState<HealthOutput | undefined>();
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(() => {
    fetch('/api/health', { cache: 'no-store' })
      .then((r) => r.json() as Promise<HealthOutput>)
      .then(setHealth)
      .catch(() => setHealth({ ok: false, liveMode: false, modelReachable: false, status: 'live_unavailable', detail: 'The server could not be reached.', version: '' }))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const value = useMemo(() => ({ health, loading, refresh }), [health, loading, refresh]);
  return <HealthContext.Provider value={value}>{children}</HealthContext.Provider>;
}

export function useHealth(): HealthState {
  return useContext(HealthContext);
}

/** Why a run cannot start right now, in words, or undefined when it can. */
export function liveBlocked(health: HealthOutput | undefined, loading: boolean): string | undefined {
  if (loading || !health) return 'Checking whether the AI model is available…';
  if (health.status === 'live') return undefined;
  if (health.status === 'live_off') return 'Runs are switched off on this deployment for now.';
  return `Runs cannot start right now: ${health.detail ?? 'the AI model cannot be reached.'}`;
}

const LOOK = {
  recording: { label: 'Recording', dot: 'bg-masked', cls: 'border-masked/40 text-masked bg-masked-soft', title: 'This is a recording of an earlier real run. No AI model is being called.' },
  live: { label: 'AI model ready', dot: 'bg-cleared', cls: 'border-cleared/40 text-cleared bg-cleared-soft', title: 'Runs call a real AI model on the server.' },
  live_off: { label: 'Runs switched off', dot: 'bg-masked', cls: 'border-masked/40 text-masked bg-masked-soft', title: 'Runs are switched off on this deployment.' },
  live_unavailable: { label: 'AI model unavailable', dot: 'bg-held', cls: 'border-held/40 text-held bg-held-soft', title: 'The AI model cannot be reached, so a run cannot start right now.' },
} as const;

/** Whether a run can start. `override` lets the run page show that this run is live, or that it is a recording. */
export function StatusPill({ override }: { override?: keyof typeof LOOK }) {
  const { health, loading } = useHealth();
  const key = override ?? health?.status;
  if (!key) return <span className="rounded-full border border-line px-2.5 py-0.5 text-xs text-muted">{loading ? 'Checking…' : 'Unknown'}</span>;
  const look = LOOK[key];
  return (
    <span role="status" title={override ? look.title : health?.detail ?? look.title} className={cx('inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold', look.cls)}>
      <span aria-hidden="true" className={cx('h-2 w-2 rounded-full', look.dot, key === 'live' && 'pulse-dot')} />
      {override === 'live' ? 'Live run' : look.label}
    </span>
  );
}
