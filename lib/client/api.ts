import type { Badge } from '../badge/schema';
import type { Catalog } from '../catalog/schema';
import type { BadgeRow, DataError, DataErrorCode, Me, RunDetail, RunSummary, WorkspaceDetail, WorkspaceSource, WorkspaceSummary } from '../db/types';
import type { RunState } from '../orchestrator/state';

/**
 * The browser's way to the data routes. The browser never talks to the
 * database: every call here goes to this app's own server, which checks the
 * session and lets the database's row level security do the rest.
 */

export type { BadgeRow, DataError, DataErrorCode, JobSummary, Me, RunDetail, RunSummary, WorkspaceDetail, WorkspaceSource, WorkspaceSummary } from '../db/types';
export { MAX_WORKSPACES_PER_USER } from '../db/types';

/** A call that did not succeed. `status` 401 means the visitor must sign in again. */
export class ApiFailure extends Error {
  constructor(
    public status: number,
    public code: DataErrorCode | 'NETWORK',
    message: string,
    /** One line per problem, when a file has several. */
    public errors: string[] = [],
    public retryable = false,
  ) {
    super(message);
    this.name = 'ApiFailure';
  }
  get signedOut(): boolean {
    return this.status === 401;
  }
}

/** Where to send a visitor whose session ended, coming back to the page they were on. */
export function signInUrl(next?: string): string {
  const path = next ?? (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : '');
  return path && path !== '/' ? `/sign-in?next=${encodeURIComponent(path)}` : '/sign-in';
}

async function call<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      ...(body !== undefined ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
      cache: 'no-store',
      credentials: 'same-origin',
      signal,
    });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    throw new ApiFailure(0, 'NETWORK', 'The server could not be reached. Check your connection and try again.', [], true);
  }
  const data = (await res.json().catch(() => null)) as ({ ok: true } & T) | DataError | null;
  if (res.ok && data && data.ok) return data;
  const failure = data && !data.ok ? data : undefined;
  throw new ApiFailure(
    res.status,
    failure?.error?.code ?? (res.status === 401 ? 'SIGNED_OUT' : 'SERVER_ERROR'),
    failure?.error?.message ?? (res.status === 401 ? 'Please sign in to continue.' : 'Something went wrong. Please try again.'),
    failure?.errors ?? [],
    failure?.error?.retryable ?? res.status >= 500,
  );
}

const enc = encodeURIComponent;

export interface SaveRunInput {
  state: RunState;
  workspaceId?: string;
  jobId?: string;
  catalog?: Catalog;
}

export interface SaveBadgeInput {
  badge: Badge;
  addedTools?: string[];
  runId?: string;
  workspaceId?: string;
  companyName?: string;
}

export const api = {
  // ---------- workspaces ----------
  async listWorkspaces(signal?: AbortSignal): Promise<WorkspaceSummary[]> {
    return (await call<{ workspaces: WorkspaceSummary[] }>('GET', '/api/workspaces', undefined, signal)).workspaces;
  },
  async getWorkspace(id: string, signal?: AbortSignal): Promise<WorkspaceDetail> {
    return (await call<{ workspace: WorkspaceDetail }>('GET', `/api/workspaces/${enc(id)}`, undefined, signal)).workspace;
  },
  /**
   * Upload a workspace file. `madeUp` is the person's confirmation that it holds only made-up or public
   * data; the server stores nothing without it. A file that fails the checks throws an ApiFailure whose
   * `errors` lists each problem.
   */
  async createWorkspace(input: { file: unknown; madeUp: true; name?: string; source?: WorkspaceSource; confirmed?: string[] }): Promise<{ workspace: WorkspaceSummary; warnings: string[] }> {
    return call<{ workspace: WorkspaceSummary; warnings: string[] }>('POST', '/api/workspaces', input);
  },
  /** Replacing the file needs the same confirmation as an upload. */
  async updateWorkspace(id: string, patch: { name?: string; file?: unknown; madeUp?: true; confirmed?: string[] }): Promise<{ workspace: WorkspaceSummary; warnings: string[] }> {
    return call<{ workspace: WorkspaceSummary; warnings: string[] }>('PATCH', `/api/workspaces/${enc(id)}`, patch);
  },
  async deleteWorkspace(id: string): Promise<void> {
    await call<object>('DELETE', `/api/workspaces/${enc(id)}`);
  },

  // ---------- runs ----------
  async listRuns(signal?: AbortSignal): Promise<RunSummary[]> {
    return (await call<{ runs: RunSummary[] }>('GET', '/api/runs', undefined, signal)).runs;
  },
  async getRun(id: string, signal?: AbortSignal): Promise<RunDetail> {
    return call<RunDetail>('GET', `/api/runs/${enc(id)}`, undefined, signal);
  },
  /** Store a run as it stands. `registered` is true when the run's signed badge is in the registry. */
  async saveRun(input: SaveRunInput): Promise<{ run: RunSummary; registered: boolean }> {
    return call<{ run: RunSummary; registered: boolean }>('PUT', `/api/runs/${enc(input.state.runId)}`, input);
  },
  async deleteRun(id: string): Promise<void> {
    await call<object>('DELETE', `/api/runs/${enc(id)}`);
  },

  // ---------- badges ----------
  async listBadges(signal?: AbortSignal): Promise<BadgeRow[]> {
    return (await call<{ badges: BadgeRow[] }>('GET', '/api/badges', undefined, signal)).badges;
  },
  async getBadge(badgeId: string, signal?: AbortSignal): Promise<BadgeRow> {
    return (await call<{ badge: BadgeRow }>('GET', `/api/badges/${enc(badgeId)}`, undefined, signal)).badge;
  },
  async saveBadge(input: SaveBadgeInput): Promise<BadgeRow> {
    return (await call<{ badge: BadgeRow }>('PUT', `/api/badges/${enc(input.badge.badgeId)}`, input)).badge;
  },
  async deleteBadge(badgeId: string): Promise<void> {
    await call<object>('DELETE', `/api/badges/${enc(badgeId)}`);
  },

  // ---------- account ----------
  /** The signed-in user, or null when nobody is signed in. */
  async me(signal?: AbortSignal): Promise<Me | null> {
    try {
      const { user, profile, usage } = await call<Me>('GET', '/api/me', undefined, signal);
      return { user, profile, usage };
    } catch (err) {
      if (err instanceof ApiFailure && (err.signedOut || err.code === 'NO_DATABASE')) return null;
      throw err;
    }
  },
  async updateProfile(patch: { fullName?: string; jobTitle?: string; guideSeen?: boolean }): Promise<Me['profile']> {
    return (await call<{ profile: Me['profile'] }>('PATCH', '/api/me', patch)).profile;
  },
  /** Closes the account and deletes everything it holds. Cannot be undone. */
  async deleteAccount(): Promise<void> {
    await call<object>('DELETE', '/api/me');
  },
  async signOut(): Promise<void> {
    await call<object>('POST', '/api/auth/sign-out');
  },
};
