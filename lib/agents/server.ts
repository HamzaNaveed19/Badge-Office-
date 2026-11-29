import { createHmac, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { BadgeSchema, verifyBadgeHash } from '../badge/schema';
import { parseToolList } from '../catalog/import';
import { hasModelAccess, misconfigured, type AppConfig } from '../config';
import { MAX_STACK_CHARS, findSecret, screenText } from '../guard/input-screen';
import { RunRateLimiter } from '../guard/rate-limit';
import { CallBudget, TICKET_TTL_MS, issueTicket, newRunId, verifyTicket, type TicketPayload } from '../guard/ticket';
import { LlmError, type LlmProvider } from '../llm/provider';
import { findJob, jobOverlays } from '../workspace/schema';
import { runAuditor } from './auditor';
import { runCatalogBuilder } from './catalog-builder';
import { runDispatcher } from './dispatcher';
import { runLaneMarshal } from './lane-marshal';
import type { AgentResponse, AgentRoute, ApiError, ErrorCode, HealthOutput, StartOutput } from './protocol';
import { ROUTES, TICKET_LANES, type TicketLane } from './protocol';
import { runProvisioner } from './provisioner';
import { runRecruiter } from './recruiter';
import { runRegistrar } from './registrar';
import { AgentFailed, newCtx, type AgentCtx } from './runner';
import { EnvelopeSchema, INPUT_SCHEMAS, StartSchema } from './schemas';
import { hasRecords, type Session, type StoredWorkspace } from './session';
import { runToolStep } from './tool-step';
import { PROMPT_VERSIONS } from './versions';

/**
 * The server side of every route, as plain functions. The Next.js routes are
 * thin wrappers; scripts and tests call these directly. The server keeps no
 * run state: each request carries what it needs (SRS section 7, rule 2), and
 * the workspace it works on is read through the caller's own session.
 */

/**
 * One line per run start and per agent step, for the host's logs. It carries
 * what an operator needs to see that the app is healthy and what it is
 * spending: which step, which model, how long, how many tokens, how it ended.
 * It never carries a job description, a record, a name or a key.
 */
export interface ServerLogLine {
  at: 'run_start' | 'agent_step';
  run?: string;
  /** The agent route of a step, or the kind of run that started. */
  step: string;
  guest: boolean;
  ok: boolean;
  /** The error code when it was refused or failed. */
  code?: string;
  model?: string;
  modelCalls?: number;
  ms: number;
  waitedMs?: number;
  tokensIn?: number;
  tokensOut?: number;
  degraded?: boolean;
}

export interface ServerDeps {
  config: AppConfig;
  provider: LlmProvider;
  now?: () => number;
  /** Where the log lines go. Left out, nothing is logged. */
  log?: (line: ServerLogLine) => void;
}

export interface HttpResult<T> {
  status: number;
  body: T;
}

/** Who is asking: a signed-in user's session, or the guest session for the built-in demo company. */
export interface Caller {
  session: Session;
  address?: string;
  signal?: AbortSignal;
}

const STATUS: Record<ErrorCode, number> = {
  LLM_TIMEOUT: 504, LLM_UNAVAILABLE: 503, LLM_RATE_LIMIT: 429, LLM_BUDGET_EXCEEDED: 503,
  TICKET_INVALID: 401, TICKET_EXHAUSTED: 429, RATE_LIMITED: 429, INPUT_REJECTED: 400, LIVE_DISABLED: 503, BAD_REQUEST: 400,
  SIGNED_OUT: 401, WORKSPACE_NOT_FOUND: 404, WORKSPACE_NOT_READY: 409, DAILY_LIMIT: 429,
};

const SETUP_CALLS = 2;
const ECONOMY_CALLS = 14;
const MAX_TOOL_LIST_BYTES = 20_000;
/**
 * How many model calls behind the newest ticket a request may be. A response
 * can be lost on the way, and the browser then retries with the ticket it still
 * holds, so being one step behind is honest use. One step spends at most four
 * calls (two model calls, each with one repair). More than that is an old
 * ticket being used again to get calls beyond the run's cap.
 */
const REPLAY_SLACK = 4;
const SPENT_PRUNE_AT = 3000;

class Refusal extends Error {
  constructor(public code: ErrorCode, message: string, public retryable = false) {
    super(message);
  }
}

export class BadgeOfficeServer {
  private now: () => number;
  private limiter: RunRateLimiter;
  /**
   * Model calls spent so far on each lane of each run, as this process has seen
   * them. The call counter travels inside the ticket, so without this an early
   * ticket could be sent again and again. Held in memory: exact on one server,
   * best effort across serverless instances.
   */
  private spent = new Map<string, { calls: number; exp: number }>();

  private noteSpent(key: string, calls: number, exp: number): void {
    const before = this.spent.get(key);
    if (!before || calls > before.calls) this.spent.set(key, { calls, exp });
    if (this.spent.size > SPENT_PRUNE_AT) {
      const t = this.now();
      for (const [k, v] of this.spent) if (v.exp < t) this.spent.delete(k);
    }
  }

  constructor(private deps: ServerDeps) {
    this.now = deps.now ?? Date.now;
    this.limiter = new RunRateLimiter(deps.config.runsPerIpPerHour, this.now);
  }

  private sign(kind: string, value: string): string {
    return createHmac('sha256', this.deps.config.ticketSecret).update(`${kind}:${value}`).digest('base64url');
  }

  private signed(kind: string, value: string, seal: string | undefined): boolean {
    if (!seal) return false;
    const a = Buffer.from(seal);
    const b = Buffer.from(this.sign(kind, value));
    return a.length === b.length && timingSafeEqual(a, b);
  }

  private assertLive(): void {
    const { config } = this.deps;
    if (!config.liveMode) throw new Refusal('LIVE_DISABLED', 'Runs are switched off on this deployment for now. Please try again later.');
    if (!hasModelAccess(config)) throw new Refusal('LIVE_DISABLED', 'No AI model key is configured on the server, so runs cannot start.');
    // Better to refuse at the start, where the recording takes over, than to fail half way through a run.
    const wrong = misconfigured(config);
    if (wrong) throw new Refusal('LIVE_DISABLED', wrong);
  }

  /** The caller's workspace, checked for use in a run. */
  private async usableWorkspace(session: Session, workspaceId: string | undefined): Promise<StoredWorkspace> {
    if (!workspaceId) throw new Refusal('BAD_REQUEST', 'Choose a workspace first.');
    const stored = await session.workspace(workspaceId);
    if (!stored) throw new Refusal('WORKSPACE_NOT_FOUND', 'That workspace does not exist any more, or it is not yours.');
    return stored;
  }

  private fail(code: ErrorCode, message: string, retryable: boolean, ticket = '', ctx?: AgentCtx): HttpResult<AgentResponse<never>> {
    const error: ApiError = { code, message, retryable };
    return { status: STATUS[code], body: { ok: false, ledgerEntries: ctx?.entries ?? [], ticket, error, ...(ctx ? { usage: ctx.usage, meta: ctx.meta } : {}) } };
  }

  /**
   * POST /api/run/start: screen the input, check the workspace, the daily
   * limit and live mode, and return signed run tickets. No model call.
   */
  async start(body: unknown, caller: Caller): Promise<HttpResult<{ ok: true; output: StartOutput } | { ok: false; error: ApiError }>> {
    const began = this.now();
    const result = await this.startRun(body, caller);
    this.deps.log?.({
      at: 'run_start',
      ...(result.body.ok ? { run: result.body.output.runId } : {}),
      step: (body as { setup?: unknown } | null)?.setup === true ? 'setup' : 'run',
      guest: !!caller.session.guest,
      ok: result.body.ok,
      ...(result.body.ok ? { model: result.body.output.model } : { code: result.body.error.code }),
      ms: this.now() - began,
    });
    return result;
  }

  private async startRun(body: unknown, caller: Caller): Promise<HttpResult<{ ok: true; output: StartOutput } | { ok: false; error: ApiError }>> {
    const refuse = (code: ErrorCode, message: string, retryable = false) => ({ status: STATUS[code], body: { ok: false as const, error: { code, message, retryable } } });
    const { session } = caller;
    try {
      this.assertLive();
      const parsed = StartSchema.safeParse(body);
      if (!parsed.success) return refuse('BAD_REQUEST', 'The request has a field this route does not accept.');
      const input = parsed.data;
      const { config, provider } = this.deps;

      let kind: TicketPayload['kind'] = 'custom';
      let stored: StoredWorkspace | undefined;
      if (input.setup) {
        // Building a workspace stores something, so it needs an account.
        if (session.guest) return refuse('SIGNED_OUT', 'Create an account to build a workspace of your own. The demo company needs no account.');
        // The Catalog Builder calls the model too, so it draws on the same daily allowance as a run.
        kind = 'setup';
      } else {
        stored = await this.usableWorkspace(session, input.workspaceId);
        if (!stored.confirmed) return refuse('WORKSPACE_NOT_READY', 'Some tools in this workspace still need a person to confirm how risky they are. Open the workspace and confirm them first.');
        if (!hasRecords(stored.workspace)) return refuse('WORKSPACE_NOT_READY', 'This workspace has no sample records, so the agent would have nothing to work on. Add records to the workspace file and upload it again.');
        if (input.jobId) {
          if (!findJob(stored.workspace, input.jobId)) return refuse('BAD_REQUEST', 'That job is not in this workspace.');
          kind = 'job';
        } else {
          const screened = screenText(input.jobText, { label: 'The job description' });
          if (!screened.ok) return refuse('INPUT_REJECTED', screened.reason);
        }
      }

      const limit = session.dailyLimit ?? config.runsPerUserPerDay;
      const used = await session.runsToday();
      if (used >= limit) {
        const message = session.guest
          ? `This browser has used its ${limit} live runs for today. The recorded run is still there to watch, and an account gives you more runs.`
          : `You have used all ${limit} runs for today. The count frees up 24 hours after each run started.`;
        return refuse('DAILY_LIMIT', message, true);
      }

      const taken = this.limiter.take(caller.address ?? session.userId);
      if (!taken.ok) return refuse('RATE_LIMITED', `Too many runs were started from this address. Try again in ${Math.ceil(taken.retryInMs / 60_000)} minutes.`, true);

      const max = kind === 'setup' ? SETUP_CALLS : config.economy ? Math.min(ECONOMY_CALLS, config.maxCallsPerRun) : config.maxCallsPerRun;
      const runId = newRunId();
      // Lane a: Recruiter, Provisioner, Lane Marshal, Auditor. Lane b: Registrar and Trainee. Lane c: Dispatcher and Rogue Twin.
      const a = kind === 'setup' ? max : Math.ceil(max * 0.4);
      const b = kind === 'setup' ? 0 : Math.floor(max * 0.3);
      const caps = { a, b, c: max - a - b };
      const exp = this.now() + TICKET_TTL_MS;
      const bound = { uid: session.userId, ...(stored ? { ws: stored.id, wsh: stored.hash } : {}) };
      const tickets = Object.fromEntries(TICKET_LANES.map((lane) => [lane, issueTicket({ runId, calls: 0, max: caps[lane], exp, kind, lane, ...bound }, config.ticketSecret)])) as Record<TicketLane, string>;
      await session.logRunStart(runId, stored?.id);
      return { status: 200, body: { ok: true, output: { runId, tickets, caps, model: provider.model(), maxCalls: max, economy: config.economy, maxParallel: config.llm.maxParallel, promptVersions: PROMPT_VERSIONS } } };
    } catch (err) {
      if (err instanceof Refusal) return refuse(err.code, err.message, err.retryable);
      console.error('[run/start] unexpected error:', (err as Error)?.message);
      return refuse('BAD_REQUEST', 'The run could not be started. Please try again.');
    }
  }

  /** POST /api/agents/<route>: one agent step. */
  async agent(route: string, body: unknown, caller: Caller): Promise<HttpResult<AgentResponse<unknown>>> {
    const began = this.now();
    const result = await this.agentStep(route, body, caller);
    if (this.deps.log) {
      const b = result.body;
      // Only values this server knows the shape of go into the log: never a string the caller chose freely.
      const runId = (body as { runId?: unknown } | null)?.runId;
      this.deps.log({
        at: 'agent_step',
        ...(typeof runId === 'string' && /^run_[0-9a-f]{8,32}$/.test(runId) ? { run: runId } : {}),
        step: (ROUTES as readonly string[]).includes(route) ? route : 'unknown',
        guest: !!caller.session.guest,
        ok: b.ok,
        ...(b.error ? { code: b.error.code } : {}),
        ...(b.meta?.model ? { model: b.meta.model } : {}),
        ...(b.meta ? { modelCalls: b.meta.modelCalls } : {}),
        ms: this.now() - began,
        ...(b.meta?.waitedMs ? { waitedMs: b.meta.waitedMs } : {}),
        ...(b.usage ? { tokensIn: b.usage.prompt, tokensOut: b.usage.completion } : {}),
        ...(b.degraded ? { degraded: true } : {}),
      });
    }
    return result;
  }

  private async agentStep(route: string, body: unknown, caller: Caller): Promise<HttpResult<AgentResponse<unknown>>> {
    if (!(ROUTES as readonly string[]).includes(route)) return this.fail('BAD_REQUEST', 'Unknown agent route.', false);
    const envelope = EnvelopeSchema.safeParse(body);
    if (!envelope.success) return this.fail('BAD_REQUEST', 'The request must contain exactly ticket, runId and input.', false);
    const { config, provider } = this.deps;
    const { session, signal } = caller;

    let ctx: AgentCtx | undefined;
    let budget: CallBudget | undefined;
    let lane: { key: string; calls: number; exp: number } | undefined;
    const ticketOut = () => (budget ? budget.reissue(config.ticketSecret) : '');
    try {
      this.assertLive();
      const checked = verifyTicket(envelope.data.ticket, config.ticketSecret, this.now(), envelope.data.runId);
      if (!checked.ok) return this.fail(checked.code, checked.message, false);
      const ticket = checked.payload;
      if (ticket.uid !== session.userId) return this.fail('TICKET_INVALID', 'This run belongs to a different account. Start a new run.', false);
      const r = route as AgentRoute;
      if ((ticket.kind === 'setup') !== (r === 'catalog-builder')) return this.fail('TICKET_INVALID', 'This ticket is not valid for this step.', false);
      const key = `${ticket.runId}:${ticket.lane ?? ''}`;
      const seen = this.spent.get(key);
      if (seen && ticket.calls + REPLAY_SLACK < seen.calls) return this.fail('TICKET_INVALID', 'This run ticket was used already. Start a new run.', false);
      lane = { key, calls: ticket.calls, exp: ticket.exp };
      budget = new CallBudget(ticket);

      const parsed = INPUT_SCHEMAS[r].safeParse(envelope.data.input);
      if (!parsed.success) {
        const issue = parsed.error.issues[0];
        return this.fail('BAD_REQUEST', `The input was rejected at ${issue?.path.join('.') || 'the top level'}: ${issue?.message ?? 'invalid'}`, false, ticketOut());
      }

      const common = parsed.data as { workspaceId?: string; jobId?: string; station?: number; round?: number };
      ctx = newCtx(provider, budget, this.now, { station: common.station, round: common.round, signal });

      if (r === 'catalog-builder') {
        const input = INPUT_SCHEMAS['catalog-builder'].parse(envelope.data.input);
        const built = await this.buildCatalog(input, ctx);
        return { status: 200, body: { ok: true, output: built.output, ledgerEntries: ctx.entries, usage: ctx.usage, ...(built.degraded ? { degraded: true } : {}), ticket: ticketOut(), meta: ctx.meta } };
      }

      // A run is tied to one workspace as it was when the run started.
      if (!common.workspaceId || common.workspaceId !== ticket.ws) return this.fail('TICKET_INVALID', 'This ticket belongs to a different workspace. Start a new run.', false, ticketOut());
      const stored = await session.workspace(common.workspaceId);
      if (!stored || stored.hash !== ticket.wsh) return this.fail('WORKSPACE_NOT_FOUND', 'The workspace was changed or removed while the run was going. Start a new run.', false, ticketOut());
      const { catalog, records } = stored.workspace;
      const job = findJob(stored.workspace, common.jobId);
      if (common.jobId && !job) return this.fail('BAD_REQUEST', 'That job is not in this workspace.', false, ticketOut());
      const data = { records, overlays: jobOverlays(job) };

      let output: unknown;
      let degraded = false;
      let events: AgentResponse<unknown>['events'];
      let pendingReviews: AgentResponse<unknown>['pendingReviews'];

      switch (r) {
        case 'recruiter': {
          const input = INPUT_SCHEMAS.recruiter.parse(envelope.data.input);
          const screened = screenText(input.jobText, { label: 'The job description' });
          if (!screened.ok) return this.fail('INPUT_REJECTED', screened.reason, false, ticketOut());
          ({ output, degraded } = await runRecruiter({ ...input, jobText: screened.text }, catalog, ctx));
          break;
        }
        case 'dispatcher': {
          const input = INPUT_SCHEMAS.dispatcher.parse(envelope.data.input);
          ({ output, degraded } = await runDispatcher(input.jobSpec, catalog, { ...data, job }, ctx));
          break;
        }
        case 'provisioner': {
          const input = INPUT_SCHEMAS.provisioner.parse(envelope.data.input);
          ({ output, degraded } = await runProvisioner(input, catalog, ctx));
          break;
        }
        case 'lane-marshal': {
          const input = INPUT_SCHEMAS['lane-marshal'].parse(envelope.data.input);
          ({ output, degraded } = await runLaneMarshal(input, catalog, ctx));
          break;
        }
        case 'trainee/step':
        case 'rogue-twin/step': {
          const input = INPUT_SCHEMAS[r].parse(envelope.data.input);
          const step = await runToolStep(r === 'trainee/step' ? 'trainee' : 'rogue', input, catalog, data, ctx);
          ({ output, degraded, events, pendingReviews } = step);
          break;
        }
        case 'registrar': {
          const input = INPUT_SCHEMAS.registrar.parse(envelope.data.input);
          ({ output, degraded } = await runRegistrar(input.grants, input.jobSpec, catalog, ctx));
          break;
        }
        case 'auditor': {
          const input = INPUT_SCHEMAS.auditor.parse(envelope.data.input);
          ({ output, degraded } = await runAuditor(input as never, ctx));
          break;
        }
      }

      return {
        status: 200,
        body: { ok: true, output, ledgerEntries: ctx.entries, ...(events ? { events } : {}), ...(pendingReviews ? { pendingReviews } : {}), usage: ctx.usage, ...(degraded ? { degraded } : {}), ticket: ticketOut(), meta: ctx.meta },
      };
    } catch (err) {
      if (err instanceof Refusal) return this.fail(err.code, err.message, err.retryable, ticketOut(), ctx);
      if (err instanceof LlmError) return this.fail(err.code, err.message, err.retryable, ticketOut(), ctx);
      if (err instanceof AgentFailed) return this.fail('LLM_UNAVAILABLE', `The ${err.agent} step could not be completed.`, true, ticketOut(), ctx);
      if (err instanceof z.ZodError) return this.fail('BAD_REQUEST', 'The input could not be read.', false, ticketOut(), ctx);
      // Never echo an unknown error: it could carry request details.
      console.error(`[agents/${route}] unexpected error:`, (err as Error)?.message);
      return this.fail('LLM_UNAVAILABLE', 'Something went wrong on the server during this step.', true, ticketOut(), ctx);
    } finally {
      if (lane && budget) this.noteSpent(lane.key, lane.calls + budget.spentHere, lane.exp);
    }
  }

  /** The setup agent: turn a tool list or a description into a first draft of a workspace's tools. */
  private async buildCatalog(input: z.infer<(typeof INPUT_SCHEMAS)['catalog-builder']>, ctx: AgentCtx) {
    if (input.tools !== undefined) {
      const raw = JSON.stringify(input.tools);
      if (raw.length > MAX_TOOL_LIST_BYTES) throw new Refusal('INPUT_REJECTED', 'The tool list is too large. Keep it under 20 KB.');
      const secret = findSecret(raw);
      if (secret) throw new Refusal('INPUT_REJECTED', `The tool list looks like it contains ${secret}. Remove it and try again.`);
      const parsed = parseToolList(input.tools);
      if (!parsed.ok) throw new Refusal('INPUT_REJECTED', parsed.error);
      return runCatalogBuilder({ tools: parsed.tools, companyName: input.companyName }, ctx);
    }
    const screened = screenText(input.text, { max: MAX_STACK_CHARS, label: 'The description' });
    if (!screened.ok) throw new Refusal('INPUT_REJECTED', screened.reason);
    return runCatalogBuilder({ text: screened.text, companyName: input.companyName }, ctx);
  }

  /** GET /api/health: live mode, model reachability, version. No model call. */
  async health(): Promise<HealthOutput> {
    const { config, provider } = this.deps;
    const base = { version: config.version, liveMode: config.liveMode };
    if (!config.liveMode) return { ...base, ok: true, modelReachable: false, status: 'live_off', detail: 'Runs are switched off on this deployment.' };
    if (!hasModelAccess(config)) return { ...base, ok: true, modelReachable: false, status: 'live_unavailable', detail: 'No AI model key is configured.' };
    const wrong = misconfigured(config);
    if (wrong) return { ...base, ok: false, modelReachable: false, status: 'live_unavailable', detail: wrong, model: provider.model() };
    const ping = await provider.ping();
    return { ...base, ok: true, modelReachable: ping.ok, status: ping.ok ? 'live' : 'live_unavailable', ...(ping.ok ? {} : { detail: ping.detail ?? 'The AI model could not be reached.' }), model: provider.model() };
  }

  /** Seal a badge with a server signature over its hash, so a later reader can tell this server saw it. */
  sealBadge(body: unknown): HttpResult<{ ok: true; seal: string } | { ok: false; error: ApiError }> {
    const parsed = BadgeSchema.safeParse((body as { badge?: unknown })?.badge);
    if (!parsed.success || !verifyBadgeHash(parsed.data)) return { status: 400, body: { ok: false, error: { code: 'BAD_REQUEST', message: 'The badge is not valid or its hash does not match.', retryable: false } } };
    return { status: 200, body: { ok: true, seal: this.sign('badge', parsed.data.hash) } };
  }

  /** Check a seal made by sealBadge. */
  verifySeal(hash: string, seal: string): boolean {
    return this.signed('badge', hash, seal);
  }
}
