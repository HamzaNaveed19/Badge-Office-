import demoFile from '../../public/demo/badge-office-demo-workspace.json';
import { parseWorkspaceFile } from '../workspace/schema';
import { DEMO_WORKSPACE_ID, OWN_WORKSPACE_ID } from './protocol';
import { storedWorkspace, type Session, type StoredWorkspace } from './session';

/**
 * The demo company that ships with the app, and the session of a visitor.
 * There is no sign-in. A visitor can run the demo company, or a company file
 * of their own that travels with each request of the run (see guest-route).
 * Nothing a visitor does is stored on the server.
 *
 * Server only. The browser reads the same file from /demo/ instead of bundling it.
 */

export { DEMO_WORKSPACE_ID, OWN_WORKSPACE_ID };
export const GUEST_USER_ID = 'guest';

let cached: StoredWorkspace | undefined;

export function demoWorkspace(): StoredWorkspace {
  if (!cached) {
    const parsed = parseWorkspaceFile(demoFile);
    if (!parsed.ok) throw new Error(`The built-in demo workspace is not valid: ${parsed.errors[0]}`);
    cached = storedWorkspace(DEMO_WORKSPACE_ID, parsed.workspace.catalog.company.name, parsed.workspace);
  }
  return cached;
}

/** True when a start request or an agent step asks for the built-in demo company. */
export function asksForDemo(body: unknown): boolean {
  if (!body || typeof body !== 'object') return false;
  const top = (body as { workspaceId?: unknown }).workspaceId;
  const input = (body as { input?: { workspaceId?: unknown } | null }).input;
  return top === DEMO_WORKSPACE_ID || (!!input && typeof input === 'object' && input.workspaceId === DEMO_WORKSPACE_ID);
}

export interface GuestUsage {
  /** Live runs this browser has started today. */
  used?: number;
  /** Live runs one browser may start in a day. */
  limit?: number;
  /** Called once a run has been given its tickets. */
  onStart?: (runId: string) => void | Promise<void>;
  /** The visitor's own company, already checked, when the request carried one. */
  own?: StoredWorkspace;
}

export function guestSession(usage: GuestUsage = {}): Session {
  return {
    userId: GUEST_USER_ID,
    guest: true,
    dailyLimit: usage.limit ?? Number.MAX_SAFE_INTEGER,
    async workspace(id) {
      if (id === DEMO_WORKSPACE_ID) return demoWorkspace();
      if (id === OWN_WORKSPACE_ID) return usage.own;
      return undefined;
    },
    async runsToday() {
      return usage.used ?? 0;
    },
    async logRunStart(runId) {
      await usage.onStart?.(runId);
    },
  };
}
