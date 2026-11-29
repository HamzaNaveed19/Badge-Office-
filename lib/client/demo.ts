import { DEMO_WORKSPACE_ID } from '../agents/protocol';
import { countRecords } from '../sandbox/records';
import type { WorkspaceSummary } from '../db/types';
import { parseWorkspaceFile, workspaceStats, type Workspace } from '../workspace/schema';

/**
 * The demo company in the browser. It is the same public file anyone can
 * download; the server holds its own copy and never trusts this one.
 */

export const DEMO_FILE_URL = '/demo/badge-office-demo-workspace.json';
export const DEMO_FILE_NAME = 'badge-office-demo-workspace.json';

let loading: Promise<Workspace> | undefined;

/** Fetch and check the demo company. The result is kept for the life of the page. */
export function loadDemoWorkspace(): Promise<Workspace> {
  loading ??= fetch(DEMO_FILE_URL)
    .then((res) => {
      if (!res.ok) throw new Error(`The demo company could not be loaded (${res.status}).`);
      return res.json() as Promise<unknown>;
    })
    .then((raw) => {
      const parsed = parseWorkspaceFile(raw);
      if (!parsed.ok) throw new Error('The demo company file did not pass its checks.');
      return parsed.workspace;
    })
    .catch((err: unknown) => {
      // A failed load must not be remembered: the next try starts again.
      loading = undefined;
      throw err;
    });
  return loading;
}

/** The demo company in the shape the job picker expects. */
export function demoSummary(ws: Workspace): WorkspaceSummary {
  return {
    id: DEMO_WORKSPACE_ID,
    name: ws.catalog.company.name,
    companyName: ws.catalog.company.name,
    source: 'upload',
    stats: workspaceStats(ws),
    jobs: ws.jobs.map((j) => ({ id: j.id, name: j.name, ...(j.summary ? { summary: j.summary } : {}), ...(j.risk ? { risk: j.risk } : {}) })),
    confirmed: true,
    hasRecords: countRecords(ws.records) > 0 || ws.jobs.some((j) => countRecords(j.records) > 0),
    createdAt: '',
    updatedAt: '',
  };
}
