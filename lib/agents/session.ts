import { countRecords } from '../sandbox/records';
import { workspaceHash, type Workspace } from '../workspace/schema';

/**
 * Who is making a request, and what the server may read and record for them.
 * The routes use the guest session in ./demo, which holds the demo company and
 * any company file the request carried; scripts and tests use the in-memory
 * one below, which can run any workspace file they are given.
 */

export interface StoredWorkspace {
  id: string;
  name: string;
  /** Fingerprint of the content. A run is tied to it at the start. */
  hash: string;
  workspace: Workspace;
  /** False while a tool's classification still waits for a person to confirm it. */
  confirmed: boolean;
}

export interface Session {
  userId: string;
  /** True for a web visitor, who may run the demo company or a company file they carry. */
  guest?: boolean;
  /** Runs this caller may start in a day, when it differs from the configured default. */
  dailyLimit?: number;
  /** The user's workspace, or undefined when it does not exist or is not theirs. */
  workspace(id: string): Promise<StoredWorkspace | undefined>;
  /** Runs this user started in the last 24 hours. */
  runsToday(): Promise<number>;
  /** Record that a run (or a Catalog Builder call) started. It counts against the daily limit. */
  logRunStart(runId: string, workspaceId?: string): Promise<void>;
}

export function storedWorkspace(id: string, name: string, workspace: Workspace, confirmed = true): StoredWorkspace {
  return { id, name, hash: workspaceHash(workspace), workspace, confirmed };
}

/** A run needs something to rehearse on. */
export function hasRecords(ws: Workspace): boolean {
  return countRecords(ws.records) > 0 || ws.jobs.some((j) => countRecords(j.records) > 0);
}

/** A session held in memory, for scripts and tests. */
export function memorySession(workspaces: Record<string, Workspace>, userId = 'local-user'): Session & { starts: string[] } {
  const starts: string[] = [];
  return {
    userId,
    starts,
    async workspace(id) {
      const ws = workspaces[id];
      return ws ? storedWorkspace(id, ws.catalog.company.name, ws) : undefined;
    },
    async runsToday() {
      return starts.length;
    },
    async logRunStart(runId) {
      starts.push(runId);
    },
  };
}
