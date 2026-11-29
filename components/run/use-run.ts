'use client';

import { useCallback, useEffect, useReducer, useRef, useState } from 'react';
import type { PendingReview, StationId } from '@/lib/agents/protocol';
import type { AppetiteId } from '@/lib/badge/schema';
import type { Catalog } from '@/lib/catalog/schema';
import { api } from '@/lib/client/api';
import { httpApi } from '@/lib/client/http-api';
import { loadReviewer, saveGuestRun, saveReviewer } from '@/lib/client/storage';
import { runOnboarding, type Human, type ReviewDecision } from '@/lib/orchestrator/machine';
import { initialState, reduce, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { findJob, jobOverlays, type Workspace } from '@/lib/workspace/schema';

/**
 * The run controller for the browser. It owns the run state, starts a run on
 * one of the account's workspaces or on the built-in demo company, stands in
 * for the two human steps (the review decision and the sign-off), and saves
 * the run as it goes: to the account for a signed-in user, to this browser for
 * a visitor with no account. Every run is live: each agent step is a real
 * model call on the server.
 */

type Action = { type: 'event'; event: RunEvent } | { type: 'restore'; state: RunState } | { type: 'reset' };

function reducer(state: RunState, action: Action): RunState {
  if (action.type === 'restore') return action.state;
  if (action.type === 'reset') return initialState();
  return reduce(state, action.event);
}

export interface StartOptions {
  workspaceId: string;
  workspace: Workspace;
  /** A job of the workspace, or leave empty and pass jobText. */
  jobId?: string;
  jobText?: string;
  appetite: AppetiteId;
  /** Stop before each new step until the person clicks Continue. */
  stepMode?: boolean;
  /** A visitor with no account, on the demo company: the run is kept in this browser, not in an account. */
  guest?: boolean;
}

/** Going through a run one step at a time. */
export interface Pace {
  stepMode: boolean;
  /** The step the run is waiting to enter. */
  waitingFor?: StationId;
}

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'error';

export interface RunController {
  state: RunState;
  /** The catalog of the workspace the run was made against. */
  catalog?: Catalog;
  /** Epoch milliseconds at which an open review card times out to Deny. */
  reviewDeadline?: number;
  start: (opts: StartOptions) => void;
  pace: Pace;
  setStepMode: (on: boolean) => void;
  continueRun: () => void;
  decideReview: (decision: 'approve' | 'deny', reviewerName: string, note?: string) => void;
  sign: (name: string, title: string) => void;
  cancel: () => void;
  /** Show a run that was saved earlier. */
  restore: (state: RunState, catalog?: Catalog) => void;
  reset: () => void;
  /** Whether the run is stored in the account. */
  saveStatus: SaveStatus;
  /** True when the page opened with nothing to start and no earlier run to show. */
  empty: boolean;
  showEmpty: () => void;
}

/** Events after which the run is written to the account. */
const SAVE_ON: ReadonlySet<RunEvent['type']> = new Set(['station', 'signoff_requested', 'signed', 'verdict', 'finished']);

export function useRun(): RunController {
  const [state, dispatch] = useReducer(reducer, undefined, initialState);
  const [catalog, setCatalog] = useState<Catalog | undefined>();
  const [reviewDeadline, setReviewDeadline] = useState<number | undefined>();
  const [empty, setEmpty] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('idle');
  const [pace, setPace] = useState<Pace>({ stepMode: false });
  const showEmpty = useCallback(() => setEmpty(true), []);

  const abortRef = useRef<AbortController | null>(null);
  const reviewRef = useRef<{ finish: (d: ReviewDecision) => void; pending: PendingReview } | null>(null);
  const signRef = useRef<((v: { name: string; title?: string } | null) => void) | null>(null);
  const paceRef = useRef<{ stepMode: boolean; release?: () => void }>({ stepMode: false });
  /** A copy of the state kept in step with every event, so a save never waits for a render. */
  const mirror = useRef<RunState>(initialState());
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const runMeta = useRef<{ workspaceId: string; jobId?: string; catalog: Catalog } | undefined>(undefined);
  /** Set while a guest's run is going: where it is kept instead of an account. */
  const guestRun = useRef<{ catalog: Catalog } | undefined>(undefined);

  /** Write the run to the account. Saves are queued, so an older one can never overwrite a newer one. */
  const persist = useCallback((snapshot: RunState) => {
    if (!snapshot.runId) return;
    if (guestRun.current) {
      setSaveStatus(saveGuestRun({ state: snapshot, catalog: guestRun.current.catalog }) ? 'saved' : 'error');
      return;
    }
    const meta = runMeta.current;
    if (!meta) return;
    setSaveStatus('saving');
    saveQueue.current = saveQueue.current
      .then(() => api.saveRun({ state: snapshot, ...meta }))
      .then(() => setSaveStatus('saved'))
      .catch(() => setSaveStatus('error'));
  }, []);

  const emit = useCallback(
    (event: RunEvent) => {
      mirror.current = reduce(mirror.current, event);
      dispatch({ type: 'event', event });
      if (SAVE_ON.has(event.type)) persist(mirror.current);
    },
    [persist],
  );

  /** Stop whatever is running. No further model call is made after this (FR-206). */
  const halt = useCallback(() => {
    abortRef.current?.abort();
    abortRef.current = null;
    reviewRef.current = null;
    signRef.current = null;
    setReviewDeadline(undefined);
    paceRef.current.release?.();
    paceRef.current.release = undefined;
    setPace((p) => ({ stepMode: p.stepMode }));
  }, []);

  const continueRun = useCallback(() => {
    paceRef.current.release?.();
    paceRef.current.release = undefined;
    setPace((p) => ({ stepMode: p.stepMode }));
  }, []);

  const setStepMode = useCallback((on: boolean) => {
    paceRef.current.stepMode = on;
    if (!on) {
      paceRef.current.release?.();
      paceRef.current.release = undefined;
    }
    setPace((p) => (on ? { ...p, stepMode: true } : { stepMode: false }));
  }, []);

  // Leaving the page stops the run. The short delay lets a development double-mount pass without stopping anything.
  const pendingHalt = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (pendingHalt.current !== undefined) {
      window.clearTimeout(pendingHalt.current);
      pendingHalt.current = undefined;
    }
    return () => {
      pendingHalt.current = window.setTimeout(halt, 80);
    };
  }, [halt]);

  const start = useCallback(
    (opts: StartOptions) => {
      halt();
      setEmpty(false);
      setSaveStatus('idle');
      const controller = new AbortController();
      abortRef.current = controller;
      const { workspace } = opts;
      const job = findJob(workspace, opts.jobId);
      mirror.current = initialState();
      runMeta.current = opts.guest ? undefined : { workspaceId: opts.workspaceId, ...(job ? { jobId: job.id } : {}), catalog: workspace.catalog };
      guestRun.current = opts.guest ? { catalog: workspace.catalog } : undefined;
      setCatalog(workspace.catalog);
      paceRef.current.stepMode = !!opts.stepMode;
      setPace({ stepMode: !!opts.stepMode });
      dispatch({ type: 'reset' });

      const human: Human = {
        review: (pending, timeoutMs, signal) =>
          new Promise<ReviewDecision>((resolve) => {
            const nobody: ReviewDecision = { decision: 'timeout', reviewer: { name: loadReviewer() || 'No reviewer', role: pending.reviewerRole ?? 'Reviewer' } };
            const timer = window.setTimeout(() => finish(nobody), timeoutMs);
            const finish = (d: ReviewDecision) => {
              window.clearTimeout(timer);
              reviewRef.current = null;
              setReviewDeadline(undefined);
              resolve(d);
            };
            reviewRef.current = { finish, pending };
            setReviewDeadline(Date.now() + timeoutMs);
            signal?.addEventListener('abort', () => finish(nobody), { once: true });
          }),
        signoff: (_info, signal) =>
          new Promise((resolve) => {
            signRef.current = resolve;
            signal?.addEventListener('abort', () => resolve(null), { once: true });
          }),
      };

      /** In step-by-step mode, wait here until the person clicks Continue. */
      const beforeStation = (station: StationId) =>
        new Promise<void>((resolve) => {
          if (!paceRef.current.stepMode || controller.signal.aborted) return resolve();
          paceRef.current.release = resolve;
          setPace({ stepMode: true, waitingFor: station });
          controller.signal.addEventListener('abort', () => resolve(), { once: true });
        });

      void runOnboarding(
        {
          workspaceId: opts.workspaceId,
          ...(job ? { jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length } : {}),
          jobText: job?.jobText ?? opts.jobText ?? '',
          appetite: opts.appetite,
          catalog: workspace.catalog,
          records: workspace.records,
          overlays: jobOverlays(job),
        },
        { api: httpApi, human, emit, signal: controller.signal, options: { beforeStation } },
      );
    },
    [emit, halt],
  );

  const decideReview = useCallback<RunController['decideReview']>((decision, reviewerName, note) => {
    const open = reviewRef.current;
    if (!open) return;
    const name = reviewerName.trim() || 'Unnamed reviewer';
    saveReviewer(name);
    open.finish({ decision, reviewer: { name, role: open.pending.reviewerRole ?? 'Reviewer' }, ...(note?.trim() ? { note: note.trim() } : {}) });
  }, []);

  const sign = useCallback<RunController['sign']>((name, title) => {
    if (!name.trim() || !signRef.current) return;
    const resolve = signRef.current;
    signRef.current = null;
    resolve({ name: name.trim(), title: title.trim() || undefined });
  }, []);

  /** Cancel a run in progress. The orchestrator records the stop and the run is saved as stopped. */
  const cancel = useCallback(() => halt(), [halt]);

  const restore = useCallback(
    (saved: RunState, savedCatalog?: Catalog) => {
      halt();
      runMeta.current = undefined;
      guestRun.current = undefined;
      mirror.current = saved;
      setCatalog(savedCatalog);
      setEmpty(false);
      setSaveStatus('saved');
      // A run that was waiting on something cannot resume after the page was left: show it as stopped.
      const settled = saved.phase === 'done' || saved.phase === 'stopped' || saved.phase === 'failed';
      dispatch({ type: 'restore', state: settled ? saved : { ...saved, phase: 'stopped', pendingReview: undefined, endReason: 'This run was interrupted before it finished: the page was closed or reloaded.' } });
    },
    [halt],
  );

  const reset = useCallback(() => {
    halt();
    runMeta.current = undefined;
    guestRun.current = undefined;
    mirror.current = initialState();
    setCatalog(undefined);
    setSaveStatus('idle');
    dispatch({ type: 'reset' });
  }, [halt]);

  return { state, catalog, reviewDeadline, start, pace, setStepMode, continueRun, decideReview, sign, cancel, restore, reset, saveStatus, empty, showEmpty };
}
