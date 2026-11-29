import type { Catalog } from '../catalog/schema';
import type { RunState } from '../orchestrator/state';

/**
 * What is kept in the browser. The server stores nothing of a visitor's, so
 * their last run on the demo company is kept here, with a few conveniences.
 */

const KEYS = { reviewer: 'badge-office:reviewer', pendingJob: 'badge-office:pending-job', guestRun: 'badge-office:guest-run', ownFile: 'badge-office:own-workspace' } as const;

/**
 * A company file of the visitor's own, kept for this tab only so that it
 * survives the step to the run page and a reload. False when it does not fit.
 */
export function saveOwnFile(file: unknown): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.sessionStorage.setItem(KEYS.ownFile, JSON.stringify(file));
    return true;
  } catch {
    return false;
  }
}

export function loadOwnFile(): unknown {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.sessionStorage.getItem(KEYS.ownFile);
    return raw ? (JSON.parse(raw) as unknown) : undefined;
  } catch {
    return undefined;
  }
}

export function clearOwnFile(): void {
  if (typeof window === 'undefined') return;
  try {
    window.sessionStorage.removeItem(KEYS.ownFile);
  } catch {
    /* storage unavailable */
  }
}

/** The last run a visitor made, as it stood when it was last written. */
export interface GuestRun {
  state: RunState;
  catalog?: Catalog;
}

/** Keep a guest's run in this browser. False when the browser has no room for it or storage is off. */
export function saveGuestRun(run: GuestRun): boolean {
  if (typeof window === 'undefined') return false;
  try {
    window.localStorage.setItem(KEYS.guestRun, JSON.stringify(run));
    return true;
  } catch {
    // Most likely the browser's storage limit. An older, smaller copy would mislead, so drop it.
    try {
      window.localStorage.removeItem(KEYS.guestRun);
    } catch {
      /* storage unavailable */
    }
    return false;
  }
}

export function loadGuestRun(): GuestRun | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.localStorage.getItem(KEYS.guestRun);
    if (!raw) return undefined;
    const run = JSON.parse(raw) as GuestRun;
    return run && typeof run === 'object' && run.state && typeof run.state.runId === 'string' && Array.isArray(run.state.ledger) ? run : undefined;
  } catch {
    return undefined;
  }
}

export function hasGuestRun(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(KEYS.guestRun) !== null;
  } catch {
    return false;
  }
}

/** The name last typed on a review card, offered again next time. */
export function loadReviewer(): string {
  if (typeof window === 'undefined') return '';
  try {
    return window.localStorage.getItem(KEYS.reviewer) ?? '';
  } catch {
    return '';
  }
}

export function saveReviewer(name: string): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(KEYS.reviewer, name);
  } catch {
    /* storage unavailable: the field will simply start empty */
  }
}

/**
 * A job on its way from the form to the run page, kept for this tab only.
 *
 * On the public demo page every run starts this way, never from the address
 * alone: a run costs model calls, so opening, sharing or crawling a link must
 * not be able to start one.
 */
export interface PendingJob {
  workspaceId: string;
  /** A job the person typed. */
  jobText?: string;
  /** A ready-made job of the workspace. */
  jobId?: string;
  appetite: string;
  stepMode?: boolean;
}

/** Hand a ready-made job of the demo company to the public run page. Call it from a click. */
export function queueDemoJob(workspaceId: string, jobId: string, appetite = 'balanced', stepMode = false): void {
  savePendingJob({ workspaceId, jobId, appetite, ...(stepMode ? { stepMode: true } : {}) });
}

/** The address of the public run page once a job has been queued for it. */
export const TRY_RUN_URL = '/try?run=1';

export function savePendingJob(job: PendingJob | undefined): void {
  if (typeof window === 'undefined') return;
  try {
    if (job) window.sessionStorage.setItem(KEYS.pendingJob, JSON.stringify(job));
    else window.sessionStorage.removeItem(KEYS.pendingJob);
  } catch {
    /* storage unavailable: the job box will simply be empty */
  }
}

export function loadPendingJob(): PendingJob | undefined {
  if (typeof window === 'undefined') return undefined;
  try {
    const raw = window.sessionStorage.getItem(KEYS.pendingJob);
    return raw ? (JSON.parse(raw) as PendingJob) : undefined;
  } catch {
    return undefined;
  }
}

/** Save text as a file on the person's computer. */
export function download(filename: string, content: string, mime = 'application/json'): void {
  const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
