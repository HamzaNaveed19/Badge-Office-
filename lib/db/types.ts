import type { Badge } from '../badge/schema';
import type { Catalog } from '../catalog/schema';
import type { RunState } from '../orchestrator/state';
import type { WorkspaceFile, WorkspaceStats } from '../workspace/schema';

/**
 * What the data routes send to the browser. Types only: safe to import from
 * client code. Dates are ISO strings.
 */

export interface JobSummary {
  id: string;
  name: string;
  summary?: string;
  risk?: string;
}

export type WorkspaceSource = 'upload' | 'built';

export interface WorkspaceSummary {
  id: string;
  name: string;
  companyName: string;
  source: WorkspaceSource;
  stats: WorkspaceStats;
  jobs: JobSummary[];
  /** False while a tool's classification still waits for a person to confirm it (built workspaces only). */
  confirmed: boolean;
  /** A run needs sample records to rehearse on. */
  hasRecords: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceDetail extends WorkspaceSummary {
  /** Fingerprint of the content. A run is tied to it. */
  hash: string;
  file: WorkspaceFile;
  warnings: string[];
  confirmedTools: string[];
}

export interface RunSummary {
  id: string;
  workspaceId?: string;
  jobId?: string;
  jobName?: string;
  jobText?: string;
  agentName?: string;
  companyName?: string;
  appetite?: string;
  phase: string;
  badgeStatus?: string;
  badgeId?: string;
  model?: string;
  llmCalls: number;
  startedAt?: string;
  finishedAt?: string;
  updatedAt: string;
}

export interface RunDetail {
  run: RunSummary;
  state: RunState;
  catalog?: Catalog;
}

export interface BadgeRow {
  id: string;
  badgeId: string;
  runId?: string;
  workspaceId?: string;
  agentName: string;
  companyName: string;
  status: string;
  version: number;
  hash: string;
  signedBy?: string;
  signedAt?: string;
  expiresAt?: string;
  badge: Badge;
  addedTools: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Me {
  user: { id: string; email: string };
  profile: { fullName: string; jobTitle: string; guideSeenAt: string | null };
  usage: { runsToday: number; limit: number };
}

export type DataErrorCode =
  | 'SIGNED_OUT' | 'NOT_FOUND' | 'BAD_REQUEST' | 'TOO_LARGE' | 'LIMIT_REACHED' | 'CONFLICT'
  | 'FORBIDDEN' | 'RATE_LIMITED' | 'NO_DATABASE' | 'SERVER_ERROR';

export interface DataError {
  ok: false;
  error: { code: DataErrorCode; message: string; retryable: boolean };
  /** One line per problem, when a file or a form has several. */
  errors?: string[];
}

export const MAX_WORKSPACES_PER_USER = 20;
/**
 * Size limits, measured on compact JSON. The database stores JSON with extra
 * spacing and has its own, slightly higher limits, so a value accepted here
 * always fits there.
 */
export const MAX_RUN_STATE_BYTES = 3_000_000;
export const MAX_CATALOG_BYTES = 600_000;
export const MAX_RUN_BODY_BYTES = MAX_RUN_STATE_BYTES + MAX_CATALOG_BYTES + 50_000;
export const MAX_BADGE_BYTES = 300_000;
