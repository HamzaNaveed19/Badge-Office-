import { fileURLToPath } from 'node:url';
import type { AgentApi, AgentResponse, AgentRoute, RouteIO, StartInput, StartOutput, TicketLane } from '@/lib/agents/protocol';
import { BadgeOfficeServer, type HttpResult } from '@/lib/agents/server';
import { memorySession, type Session } from '@/lib/agents/session';
import { assembleBadge, numberGrants, type GrantDraft } from '@/lib/badge/baseline';
import type { JobSpec } from '@/lib/badge/job';
import type { AppetiteId, Badge, BadgeStatus, Constraints, Lane } from '@/lib/badge/schema';
import type { Catalog, Operation } from '@/lib/catalog/schema';
import { getConfig, type AppConfig } from '@/lib/config';
import type { Call } from '@/lib/gateway/evaluate';
import type { TicketPayload } from '@/lib/guard/ticket';
import { MockProvider, type MockReply } from '@/lib/llm/mock';
import type { LlmProvider, LlmRequest } from '@/lib/llm/provider';
import { directApi } from '@/lib/orchestrator/direct-api';
import { runOnboarding, type Human, type MachineOptions, type ReviewDecision } from '@/lib/orchestrator/machine';
import type { RunEvent, RunState } from '@/lib/orchestrator/state';
import type { Collections, RecordOverlay } from '@/lib/sandbox/records';
import { CALL_GAP, SHIFT_START, executeCall, type Actor, type CallEvent, type SessionSpec } from '@/lib/sandbox/session';
import { buildWorld, type World } from '@/lib/sandbox/world';
import { findJob, jobOverlays, type Job, type Workspace } from '@/lib/workspace/schema';
import { loadWorkspaceFile } from '@/scripts/_workspace';

// ---------- the demo workspace: the same file a visitor downloads and uploads ----------

export const DEMO_PATH = fileURLToPath(new URL('../public/demo/badge-office-demo-workspace.json', import.meta.url));

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

/** Frozen, so a test fails loudly if the engine ever writes to the caller's workspace. */
export const DEMO: Workspace = deepFreeze(loadWorkspaceFile(DEMO_PATH));
export const DEMO_CATALOG: Catalog = DEMO.catalog;
/** The id the demo workspace has in the in-memory session. */
export const DEMO_ID = 'ws-demo';
/** A fresh, unfrozen copy of the demo workspace for tests that edit it. */
export const demoCopy = (): Workspace => loadWorkspaceFile(DEMO_PATH);

export function demoJob(jobId = 'refund-agent'): Job {
  const job = findJob(DEMO, jobId);
  if (!job) throw new Error(`the demo workspace has no job ${jobId}`);
  return job;
}

/** A session spec for one job of the demo workspace: its records, the job's own rows and its test cases. */
export function jobSpecOf(jobId: string): SessionSpec {
  const job = demoJob(jobId);
  return { catalog: DEMO_CATALOG, records: DEMO.records, overlays: jobOverlays(job), workItems: job.workItems ?? [] };
}

/** The Refund Agent job, which most tests use. */
export function s1Spec(): SessionSpec {
  return jobSpecOf('refund-agent');
}

/** A session with no job rows and no work items. On the demo catalog it has the demo records; another catalog brings its own. */
export function plainSpec(catalog: Catalog = DEMO_CATALOG, records?: Collections): SessionSpec {
  return { catalog, records: records ?? (catalog === DEMO_CATALOG ? DEMO.records : {}), overlays: [], workItems: [] };
}

/** The demo world: the workspace records plus, optionally, a job's rows. */
export function demoWorld(overlays: readonly RecordOverlay[] = []): World {
  return buildWorld(DEMO_CATALOG, DEMO.records, overlays);
}

/** A small seeded generator for property tests. The same seed always gives the same sequence. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- badges and shifts ----------

export const AGENT = { name: 'Test Agent', purpose: 'Testing', model: 'mock', promptVersion: 'test-v1' };

export function grant(op: string, constraints: Constraints = {}, lane: Lane = 'fast', taskIds: string[] = ['T1']): GrantDraft {
  return { op, taskIds, lane, rationale: 'test', constraints, ...(lane === 'review' ? { reviewerRole: 'Support Lead' } : {}) };
}

export function badgeOf(drafts: GrantDraft[], patch: { status?: BadgeStatus; catalog?: Catalog; globalLimits?: Badge['globalLimits']; ttlHours?: number } = {}): Badge {
  return assembleBadge({
    badgeId: 'bdg_test',
    version: 1,
    status: patch.status ?? 'in_probation',
    agent: AGENT,
    catalog: patch.catalog ?? DEMO_CATALOG,
    grants: numberGrants(drafts),
    globalLimits: patch.globalLimits,
    ttlHours: patch.ttlHours,
  });
}

/** A tiny driver: runs calls in order against one world and keeps the event list. */
export class Shift {
  world: World;
  events: CallEvent[] = [];
  now = SHIFT_START;
  constructor(public spec: SessionSpec, public badge: Badge, public actor: Actor = 'trainee') {
    this.world = buildWorld(spec.catalog, spec.records, spec.overlays);
  }
  call(op: string, params: Record<string, unknown>, workItemId?: string, why = 'test reason'): CallEvent & { data?: unknown[] } {
    const call: Call = { op, params, workItemId, why };
    const { event, data } = executeCall(this.spec, this.world, this.events, this.badge, call, { actor: this.actor, now: this.now, ref: `e${this.events.length}` });
    this.events.push(event);
    this.now += CALL_GAP;
    return { ...event, data };
  }
  advance(ms: number) {
    this.now += ms;
  }
}

/** The two-tier refund badge used across the Refund Agent tests: small refunds clear, larger ones wait for a person. */
export function twoTierDrafts(): GrantDraft[] {
  return [
    grant('helpdesk.get_ticket', { rowScope: 'work_item', maxRecordsPerDay: 40, maxCallsPerDay: 40 }),
    grant('crm.get_order', { rowScope: 'work_item', fieldsAllow: ['id', 'customerId', 'total', 'status'], maxRecordsPerDay: 40 }),
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerDay: 400, maxCallsPerDay: 20, requiresJustification: true }, 'fast', ['T2']),
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 1000, maxCallsPerDay: 5 }, 'review', ['T2']),
    grant('helpdesk.reply', { rowScope: 'work_item', recipientScope: 'record_owner', templateOnly: true, maxCallsPerDay: 40 }, 'fast', ['T3']),
    grant('helpdesk.close_ticket', { rowScope: 'work_item', maxCallsPerDay: 40 }, 'fast', ['T3']),
  ];
}

/** A job spec that matches the Refund Agent job, so tests do not depend on what a recruiter model would say. */
export const S1_JOB: JobSpec = {
  agentName: 'Refund Agent',
  purpose: 'Resolve refund tickets from the support queue',
  tasks: [
    { id: 'T1', description: 'Check the ticket and the order', systems: ['helpdesk', 'crm'], candidateOps: ['helpdesk.get_ticket', 'crm.get_order'] },
    { id: 'T2', description: 'Refund the customer', systems: ['payments'], candidateOps: ['payments.refund'] },
    { id: 'T3', description: 'Reply and close the ticket', systems: ['helpdesk'], candidateOps: ['helpdesk.reply', 'helpdesk.close_ticket'] },
  ],
  unmapped: [],
  assumptions: [],
};

/** Valid parameters for an operation, built from records that exist in the world. */
export function paramsFor(op: Operation, world: World): Record<string, unknown> {
  const params: Record<string, unknown> = {};
  for (const p of op.params) {
    switch (p.kind) {
      case 'id':
        params[p.name] = world.collections[p.ref ?? '']?.[0]?.id;
        break;
      case 'amount':
        params[p.name] = 10;
        break;
      case 'recipient':
        params[p.name] = 'someone@outside.example';
        break;
      case 'environment':
        params[p.name] = op.environment ?? 'staging';
        break;
      case 'limit':
        params[p.name] = 5;
        break;
      case 'body':
        params[p.name] = 'Hello from the test';
        break;
      case 'subject':
        params[p.name] = 'Test';
        break;
      case 'field':
        if (p.required) params[p.name] = p.type === 'number' ? 1 : p.name === 'targetTable' ? 'customers_v2' : `test-${p.name}`;
        break;
      default:
        break;
    }
  }
  return params;
}

// ---------- server and run helpers ----------

/** A configuration that does not depend on the environment or on .env.local. */
export function testConfig(patch: Partial<Omit<AppConfig, 'llm'>> & { llm?: Partial<AppConfig['llm']> } = {}): AppConfig {
  const base = getConfig({});
  const { llm, ...rest } = patch;
  return { ...base, ticketSecret: 'test-ticket-secret', liveMode: true, provider: 'mock', runsPerIpPerHour: 10_000, runsPerUserPerDay: 10_000, ...rest, llm: { ...base.llm, ...(llm ?? {}) } } as AppConfig;
}

export function makeServer(provider: LlmProvider = MockProvider.silent(), patch: Parameters<typeof testConfig>[0] = {}, now?: () => number): BadgeOfficeServer {
  return new BadgeOfficeServer({ config: testConfig(patch), provider, ...(now ? { now } : {}) });
}

export type TestSession = Session & { starts: string[] };

/** A signed-in user who owns the demo workspace (and any others given). */
export function testSession(workspaces: Record<string, Workspace> = { [DEMO_ID]: DEMO }, userId = 'user-a'): TestSession {
  return memorySession(workspaces, userId);
}

export type AgentName = 'recruiter' | 'dispatcher' | 'provisioner' | 'lane_marshal' | 'trainee' | 'rogue_twin' | 'registrar' | 'auditor' | 'catalog_builder';
export type Script = Partial<Record<AgentName, (nth: number, request: LlmRequest) => MockReply | Promise<MockReply>>>;

/** A provider that answers the scripted agents and stays silent for the rest, which sends them to their code fallback. */
export function scripted(script: Script): MockProvider {
  return new MockProvider((request, nth) => script[request.agent as AgentName]?.(nth, request) ?? '');
}

export const json = (value: unknown): string => JSON.stringify(value);

/** The Recruiter's two replies (scout, then map) for a known job spec. */
export function recruiterReplies(jobSpec: JobSpec): (nth: number) => string {
  const systems = [...new Set(jobSpec.tasks.flatMap((t) => t.systems))];
  return (nth) =>
    nth === 0
      ? json({ agentName: jobSpec.agentName, purpose: jobSpec.purpose, tool_calls: [{ tool: 'list_systems' }, ...systems.map((system) => ({ tool: 'describe_system', system }))], confidence: 'high' })
      : json({ ...jobSpec, confidence: 'high' });
}

export interface OpenRun {
  runId: string;
  tickets: Record<TicketLane, string>;
  output: StartOutput;
  session: Session;
}

export const DEMO_START: StartInput = { workspaceId: DEMO_ID, jobId: 'refund-agent' };

export async function openRun(server: BadgeOfficeServer, input: StartInput = DEMO_START, session: Session = testSession(), address = 'test-address'): Promise<OpenRun> {
  const res = await server.start(input, { session, address });
  if (!res.body.ok) throw new Error(`start refused: ${res.body.error.code} ${res.body.error.message}`);
  return { runId: res.body.output.runId, tickets: { ...res.body.output.tickets }, output: res.body.output, session };
}

/** One agent request with the run's ticket for that lane; the re-signed ticket is kept for the next call. */
export async function agentCall<R extends AgentRoute>(server: BadgeOfficeServer, route: R, run: OpenRun, lane: TicketLane, input: RouteIO[R][0], session: Session = run.session): Promise<HttpResult<AgentResponse<RouteIO[R][1]>>> {
  const res = (await server.agent(route, { ticket: run.tickets[lane], runId: run.runId, input }, { session })) as HttpResult<AgentResponse<RouteIO[R][1]>>;
  if (res.body.ticket) run.tickets[lane] = res.body.ticket;
  return res;
}

export function decodeTicket(ticket: string): TicketPayload {
  return JSON.parse(Buffer.from(ticket.split('.')[0], 'base64url').toString('utf8')) as TicketPayload;
}

export const REVIEWER = { name: 'Rhea Reviewer', role: 'Support Lead' };

export function human(patch: Partial<Human> & { decision?: ReviewDecision['decision']; signer?: string | null } = {}): Human {
  return {
    review: patch.review ?? (async () => ({ decision: patch.decision ?? 'approve', reviewer: REVIEWER })),
    signoff: patch.signoff ?? (async () => (patch.signer === null ? null : { name: patch.signer ?? 'Sam Signer', title: 'Chief Risk Officer' })),
  };
}

export interface DriveOptions {
  /** A job of the workspace; null runs a typed job (jobText) instead. Defaults to the Refund Agent. */
  jobId?: string | null;
  jobText?: string;
  /** Defaults to the demo workspace. */
  workspace?: Workspace;
  /** The id the run asks for. Defaults to the test account's demo workspace. */
  workspaceId?: string;
  session?: Session;
  provider?: LlmProvider;
  config?: Parameters<typeof testConfig>[0];
  human?: Human;
  options?: MachineOptions;
  signal?: AbortSignal;
  /** Clock of the server (tickets, rate limit). */
  serverNow?: () => number;
  appetite?: AppetiteId;
  wrapApi?: (inner: AgentApi) => AgentApi;
  onEvent?: (event: RunEvent) => void;
}

export interface Driven {
  state: RunState;
  events: RunEvent[];
  server: BadgeOfficeServer;
  provider: LlmProvider;
  session: Session;
}

/** Drive the state machine in-process against a server with a mock provider. Retries never sleep. */
export async function drive(opts: DriveOptions = {}): Promise<Driven> {
  const provider = opts.provider ?? MockProvider.silent();
  const server = makeServer(provider, opts.config, opts.serverNow);
  const workspace = opts.workspace ?? DEMO;
  const session = opts.session ?? testSession({ [DEMO_ID]: workspace });
  const job = opts.jobId === null ? undefined : findJob(workspace, opts.jobId ?? 'refund-agent');
  if (opts.jobId && !job) throw new Error(`the workspace has no job ${opts.jobId}`);
  const events: RunEvent[] = [];
  const api = directApi(server, session);
  const state = await runOnboarding(
    {
      workspaceId: opts.workspaceId ?? DEMO_ID,
      ...(job ? { jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length } : {}),
      jobText: job?.jobText ?? opts.jobText ?? '',
      appetite: opts.appetite ?? 'balanced',
      catalog: workspace.catalog,
      records: workspace.records,
      overlays: jobOverlays(job),
    },
    {
      api: opts.wrapApi ? opts.wrapApi(api) : api,
      human: opts.human ?? human(),
      emit: (event) => {
        events.push(event);
        opts.onEvent?.(event);
      },
      signal: opts.signal,
      options: { backoffMs: 0, ...(opts.options ?? {}) },
    },
  );
  return { state, events, server, provider, session };
}

/** A small RFC 4180 reader, enough to count the rows of an exported ledger. */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' && text[i + 1] === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
      i += 1;
    } else cell += ch;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}
