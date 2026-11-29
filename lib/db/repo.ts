import { hasRecords } from '../agents/session';
import type { Badge } from '../badge/schema';
import type { Catalog } from '../catalog/schema';
import { currentBadge, type RunState } from '../orchestrator/state';
import { workspaceHash, workspaceStats, workspaceToFile, type Workspace, type WorkspaceFile, type WorkspaceStats } from '../workspace/schema';
import { isUuid } from './ids';
import type { Db } from './server';
import type { BadgeRow, JobSummary, Me, RunDetail, RunSummary, WorkspaceDetail, WorkspaceSource, WorkspaceSummary } from './types';

/**
 * Reads and writes, one function each. Every function takes the request's own
 * client, so row level security applies to all of them: a query can only ever
 * touch the signed-in user's rows.
 */

export class DbError extends Error {
  constructor(public where: string, public code?: string) {
    super(`database error in ${where}${code ? ` (${code})` : ''}`);
    this.name = 'DbError';
  }
}

type PgError = { code?: string; message?: string } | null;
const raise = (where: string, error: PgError): never => {
  throw new DbError(where, error?.code);
};

const text = (v: unknown): string | undefined => (typeof v === 'string' && v ? v : undefined);
const iso = (v: unknown): string => (typeof v === 'string' ? v : '');

// ---------- workspaces ----------

const WORKSPACE_LIST = 'id,name,company_name,source,stats,jobs,is_confirmed,has_records,created_at,updated_at';

interface WorkspaceRow {
  id: string;
  name: string;
  company_name: string;
  source: WorkspaceSource;
  stats: WorkspaceStats;
  jobs: JobSummary[];
  is_confirmed: boolean;
  has_records: boolean;
  created_at: string;
  updated_at: string;
  content?: WorkspaceFile;
  content_hash?: string;
  confirmed?: string[];
}

function toSummary(row: WorkspaceRow): WorkspaceSummary {
  return {
    id: row.id,
    name: row.name,
    companyName: row.company_name,
    source: row.source,
    stats: row.stats,
    jobs: Array.isArray(row.jobs) ? row.jobs : [],
    confirmed: row.is_confirmed,
    hasRecords: row.has_records,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Everything derived from a workspace's content, computed in one place so the columns never disagree. */
function derived(workspace: Workspace, source: WorkspaceSource, confirmed: readonly string[]) {
  const toolIds = new Set(workspace.catalog.operations.map((o) => o.id));
  const kept = [...new Set(confirmed.filter((id) => toolIds.has(id)))];
  return {
    company_name: workspace.catalog.company.name,
    content: workspaceToFile(workspace),
    content_hash: workspaceHash(workspace),
    confirmed: kept,
    is_confirmed: source === 'upload' || kept.length === toolIds.size,
    has_records: hasRecords(workspace),
    stats: workspaceStats(workspace),
    jobs: workspace.jobs.map((j): JobSummary => ({ id: j.id, name: j.name, ...(j.summary ? { summary: j.summary } : {}), ...(j.risk ? { risk: j.risk } : {}) })),
  };
}

export async function listWorkspaces(db: Db): Promise<WorkspaceSummary[]> {
  const { data, error } = await db.from('workspaces').select(WORKSPACE_LIST).order('created_at', { ascending: false }).limit(100);
  if (error) raise('listWorkspaces', error);
  return ((data ?? []) as unknown as WorkspaceRow[]).map(toSummary);
}

export async function countWorkspaces(db: Db): Promise<number> {
  const { count, error } = await db.from('workspaces').select('id', { count: 'exact', head: true });
  if (error) raise('countWorkspaces', error);
  return count ?? 0;
}

/** The stored row with its content, or undefined when it does not exist or is not the user's. */
export async function getWorkspaceRow(db: Db, id: string): Promise<(WorkspaceRow & { content: WorkspaceFile; content_hash: string; confirmed: string[] }) | undefined> {
  if (!isUuid(id)) return undefined;
  const { data, error } = await db.from('workspaces').select(`${WORKSPACE_LIST},content,content_hash,confirmed`).eq('id', id).maybeSingle();
  if (error) raise('getWorkspace', error);
  return (data as never) ?? undefined;
}

export function toWorkspaceDetail(row: WorkspaceRow & { content: WorkspaceFile; content_hash: string; confirmed: string[] }, warnings: string[]): WorkspaceDetail {
  return { ...toSummary(row), hash: row.content_hash, file: row.content, warnings, confirmedTools: Array.isArray(row.confirmed) ? row.confirmed : [] };
}

export async function insertWorkspace(db: Db, userId: string, input: { name: string; source: WorkspaceSource; workspace: Workspace; confirmed: readonly string[] }): Promise<WorkspaceSummary> {
  const { data, error } = await db
    .from('workspaces')
    .insert({ user_id: userId, name: input.name, source: input.source, ...derived(input.workspace, input.source, input.confirmed) })
    .select(WORKSPACE_LIST)
    .single();
  if (error) raise('insertWorkspace', error);
  return toSummary(data as unknown as WorkspaceRow);
}

export async function updateWorkspace(db: Db, id: string, patch: { name?: string; source: WorkspaceSource; workspace?: Workspace; confirmed?: readonly string[]; current: { workspace: Workspace; confirmed: readonly string[] } }): Promise<WorkspaceSummary | undefined> {
  if (!isUuid(id)) return undefined;
  const workspace = patch.workspace ?? patch.current.workspace;
  const confirmed = patch.confirmed ?? patch.current.confirmed;
  const changes = {
    ...(patch.name !== undefined ? { name: patch.name } : {}),
    ...(patch.workspace || patch.confirmed ? derived(workspace, patch.source, confirmed) : {}),
  };
  const { data, error } = await db.from('workspaces').update(changes).eq('id', id).select(WORKSPACE_LIST).maybeSingle();
  if (error) raise('updateWorkspace', error);
  return data ? toSummary(data as unknown as WorkspaceRow) : undefined;
}

export async function deleteWorkspace(db: Db, id: string): Promise<boolean> {
  if (!isUuid(id)) return false;
  const { data, error } = await db.from('workspaces').delete().eq('id', id).select('id');
  if (error) raise('deleteWorkspace', error);
  return (data ?? []).length > 0;
}

/** Just enough to decide whether a cached copy is still current. */
export async function getWorkspaceHead(db: Db, id: string): Promise<{ id: string; name: string; content_hash: string; is_confirmed: boolean } | undefined> {
  if (!isUuid(id)) return undefined;
  const { data, error } = await db.from('workspaces').select('id,name,content_hash,is_confirmed').eq('id', id).maybeSingle();
  if (error) raise('getWorkspaceHead', error);
  return (data as never) ?? undefined;
}

export async function getWorkspaceContent(db: Db, id: string): Promise<unknown | undefined> {
  const { data, error } = await db.from('workspaces').select('content').eq('id', id).maybeSingle();
  if (error) raise('getWorkspaceContent', error);
  return (data as { content?: unknown } | null)?.content;
}

// ---------- runs ----------

const RUN_LIST = 'id,workspace_id,job_id,job_name,job_text,appetite,company_name,agent_name,phase,badge_status,badge_id,model,llm_calls,started_at,finished_at,updated_at';

function toRunSummary(row: Record<string, unknown>): RunSummary {
  return {
    id: String(row.id),
    ...(text(row.workspace_id) ? { workspaceId: text(row.workspace_id) } : {}),
    ...(text(row.job_id) ? { jobId: text(row.job_id) } : {}),
    ...(text(row.job_name) ? { jobName: text(row.job_name) } : {}),
    ...(text(row.job_text) ? { jobText: text(row.job_text) } : {}),
    ...(text(row.agent_name) ? { agentName: text(row.agent_name) } : {}),
    ...(text(row.company_name) ? { companyName: text(row.company_name) } : {}),
    ...(text(row.appetite) ? { appetite: text(row.appetite) } : {}),
    phase: String(row.phase ?? ''),
    ...(text(row.badge_status) ? { badgeStatus: text(row.badge_status) } : {}),
    ...(text(row.badge_id) ? { badgeId: text(row.badge_id) } : {}),
    ...(text(row.model) ? { model: text(row.model) } : {}),
    llmCalls: typeof row.llm_calls === 'number' ? row.llm_calls : 0,
    ...(text(row.started_at) ? { startedAt: text(row.started_at) } : {}),
    ...(text(row.finished_at) ? { finishedAt: text(row.finished_at) } : {}),
    updatedAt: iso(row.updated_at),
  };
}

export async function listRuns(db: Db): Promise<RunSummary[]> {
  const { data, error } = await db.from('runs').select(RUN_LIST).order('started_at', { ascending: false, nullsFirst: false }).limit(100);
  if (error) raise('listRuns', error);
  return ((data ?? []) as unknown as Record<string, unknown>[]).map(toRunSummary);
}

export async function getRun(db: Db, id: string): Promise<RunDetail | undefined> {
  const { data, error } = await db.from('runs').select(`${RUN_LIST},state,catalog`).eq('id', id).maybeSingle();
  if (error) raise('getRun', error);
  if (!data) return undefined;
  const row = data as unknown as Record<string, unknown>;
  return { run: toRunSummary(row), state: row.state as RunState, ...(row.catalog ? { catalog: row.catalog as Catalog } : {}) };
}

/** True when this user started this run through the server. Only such runs can be saved. */
export async function runWasStarted(db: Db, runId: string): Promise<{ started: boolean; workspaceId?: string }> {
  const { data, error } = await db.from('run_starts').select('workspace_id').eq('run_id', runId).limit(1);
  if (error) raise('runWasStarted', error);
  const row = (data ?? [])[0] as { workspace_id?: string | null } | undefined;
  return { started: !!row, ...(row?.workspace_id ? { workspaceId: row.workspace_id } : {}) };
}

const clip = (v: string | undefined, max: number): string | null => (v ? v.slice(0, max) : null);

/** Insert or update a run. The list columns are derived from the state here, never taken from the client. */
export async function saveRun(db: Db, userId: string, input: { state: RunState; workspaceId?: string; jobId?: string; catalog?: Catalog }): Promise<RunSummary | 'conflict'> {
  const { state } = input;
  const badge = currentBadge(state);
  const row = {
    id: state.runId,
    user_id: userId,
    job_id: clip(input.jobId ?? state.jobId, 60),
    job_name: clip(state.jobName, 120),
    job_text: clip(state.jobText, 2000),
    appetite: clip(state.appetite, 40),
    company_name: clip(state.companyName, 120),
    agent_name: clip(badge?.agent.name ?? state.jobSpec?.agentName, 120),
    phase: String(state.phase).slice(0, 40),
    badge_status: clip(badge?.status, 40),
    badge_id: clip(badge?.badgeId, 80),
    model: clip(state.model, 120),
    llm_calls: Math.max(0, Math.floor(state.usage?.calls ?? 0)),
    prompt_tokens: Math.max(0, Math.floor(state.usage?.promptTokens ?? 0)),
    completion_tokens: Math.max(0, Math.floor(state.usage?.completionTokens ?? 0)),
    state,
    started_at: validDate(state.startedAt),
    finished_at: validDate(state.finishedAt),
    // Set only when given, so a later save without them does not erase what an earlier save stored.
    ...(input.workspaceId ? { workspace_id: input.workspaceId } : {}),
    ...(input.catalog ? { catalog: input.catalog } : {}),
  };
  const { data, error } = await db.from('runs').upsert(row, { onConflict: 'id' }).select(RUN_LIST).maybeSingle();
  // Another account already holds this id: row level security refuses the write.
  if (error?.code === '42501' || (!error && !data)) return 'conflict';
  // The workspace was deleted meanwhile: store the run without the link.
  if (error?.code === '23503' && input.workspaceId) return saveRun(db, userId, { ...input, workspaceId: undefined });
  if (error) raise('saveRun', error);
  return toRunSummary(data as unknown as Record<string, unknown>);
}

function validDate(value: string | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

export async function deleteRun(db: Db, id: string): Promise<boolean> {
  const { data, error } = await db.from('runs').delete().eq('id', id).select('id');
  if (error) raise('deleteRun', error);
  return (data ?? []).length > 0;
}

// ---------- badges ----------

function toBadgeRow(row: Record<string, unknown>): BadgeRow {
  return {
    id: String(row.id),
    badgeId: String(row.badge_id),
    ...(text(row.run_id) ? { runId: text(row.run_id) } : {}),
    ...(text(row.workspace_id) ? { workspaceId: text(row.workspace_id) } : {}),
    agentName: String(row.agent_name ?? ''),
    companyName: String(row.company_name ?? ''),
    status: String(row.status ?? ''),
    version: typeof row.version === 'number' ? row.version : 1,
    hash: String(row.hash ?? ''),
    ...(text(row.signed_by) ? { signedBy: text(row.signed_by) } : {}),
    ...(text(row.signed_at) ? { signedAt: text(row.signed_at) } : {}),
    ...(text(row.expires_at) ? { expiresAt: text(row.expires_at) } : {}),
    badge: row.badge as Badge,
    addedTools: Array.isArray(row.added_tools) ? (row.added_tools as string[]) : [],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

export async function listBadges(db: Db): Promise<BadgeRow[]> {
  const { data, error } = await db.from('badges').select('*').order('created_at', { ascending: false }).limit(100);
  if (error) raise('listBadges', error);
  return ((data ?? []) as Record<string, unknown>[]).map(toBadgeRow);
}

export async function getBadge(db: Db, badgeId: string): Promise<BadgeRow | undefined> {
  const { data, error } = await db.from('badges').select('*').eq('badge_id', badgeId).maybeSingle();
  if (error) raise('getBadge', error);
  return data ? toBadgeRow(data as Record<string, unknown>) : undefined;
}

function badgeColumns(badge: Badge) {
  const last = badge.signatures[badge.signatures.length - 1];
  return {
    badge_id: badge.badgeId,
    agent_name: badge.agent.name.slice(0, 120),
    status: badge.status,
    version: badge.version,
    hash: badge.hash,
    signed_by: last ? last.name.slice(0, 120) : null,
    signed_at: validDate(last?.signedAt),
    expires_at: validDate(badge.validity.expiresAt),
    badge,
  };
}

export interface BadgeLinks {
  addedTools?: string[];
  runId?: string;
  workspaceId?: string;
  companyName?: string;
}

/** Insert or replace a badge in the registry. Links that are not given keep their stored value. */
export async function saveBadge(db: Db, userId: string, badge: Badge, links: BadgeLinks = {}): Promise<BadgeRow> {
  const row = {
    user_id: userId,
    ...badgeColumns(badge),
    ...(links.addedTools ? { added_tools: links.addedTools } : {}),
    ...(links.runId ? { run_id: links.runId } : {}),
    ...(links.workspaceId ? { workspace_id: links.workspaceId } : {}),
    ...(links.companyName !== undefined ? { company_name: links.companyName.slice(0, 120) } : {}),
  };
  const { data, error } = await db.from('badges').upsert(row, { onConflict: 'user_id,badge_id' }).select('*').single();
  // A link points at a run or workspace that no longer exists: store the badge without the links.
  if (error?.code === '23503' && (links.runId || links.workspaceId)) return saveBadge(db, userId, badge, { ...links, runId: undefined, workspaceId: undefined });
  if (error) raise('saveBadge', error);
  return toBadgeRow(data as Record<string, unknown>);
}

/** Put a run's signed badge in the registry unless it is already there. Later registry changes are never overwritten by a run. */
export async function addBadgeFromRun(db: Db, userId: string, badge: Badge, links: BadgeLinks): Promise<void> {
  const existing = await getBadge(db, badge.badgeId);
  if (existing) return;
  await saveBadge(db, userId, badge, links);
}

export async function deleteBadge(db: Db, badgeId: string): Promise<boolean> {
  const { data, error } = await db.from('badges').delete().eq('badge_id', badgeId).select('id');
  if (error) raise('deleteBadge', error);
  return (data ?? []).length > 0;
}

// ---------- profile and usage ----------

const DAY_MS = 86_400_000;

export async function runsToday(db: Db, now = Date.now()): Promise<number> {
  const { count, error } = await db.from('run_starts').select('id', { count: 'exact', head: true }).gte('started_at', new Date(now - DAY_MS).toISOString());
  if (error) raise('runsToday', error);
  return count ?? 0;
}

export async function logRunStart(db: Db, userId: string, runId: string, workspaceId?: string): Promise<void> {
  const { error } = await db.from('run_starts').insert({ user_id: userId, run_id: runId, ...(workspaceId && isUuid(workspaceId) ? { workspace_id: workspaceId } : {}) });
  if (error) raise('logRunStart', error);
}

export async function getProfile(db: Db, userId: string): Promise<Me['profile']> {
  const { data, error } = await db.from('profiles').select('full_name,job_title,guide_seen_at').eq('id', userId).maybeSingle();
  if (error) raise('getProfile', error);
  const row = (data ?? {}) as { full_name?: string | null; job_title?: string | null; guide_seen_at?: string | null };
  return { fullName: row.full_name ?? '', jobTitle: row.job_title ?? '', guideSeenAt: row.guide_seen_at ?? null };
}

export async function updateProfile(db: Db, userId: string, patch: { fullName?: string; jobTitle?: string; guideSeen?: boolean }): Promise<Me['profile']> {
  const changes = {
    ...(patch.fullName !== undefined ? { full_name: patch.fullName.trim().slice(0, 120) || null } : {}),
    ...(patch.jobTitle !== undefined ? { job_title: patch.jobTitle.trim().slice(0, 120) || null } : {}),
    ...(patch.guideSeen !== undefined ? { guide_seen_at: patch.guideSeen ? new Date().toISOString() : null } : {}),
  };
  if (Object.keys(changes).length > 0) {
    const { error } = await db.from('profiles').update(changes).eq('id', userId);
    if (error) raise('updateProfile', error);
  }
  return getProfile(db, userId);
}

export async function deleteAccount(db: Db): Promise<void> {
  const { error } = await db.rpc('delete_my_account');
  if (error) raise('deleteAccount', error);
}

/** One cheap query that proves the database answers. */
export async function ping(db: Db): Promise<boolean> {
  try {
    const { error } = await db.from('profiles').select('id', { head: true, count: 'exact' }).limit(1);
    return !error;
  } catch {
    return false;
  }
}
