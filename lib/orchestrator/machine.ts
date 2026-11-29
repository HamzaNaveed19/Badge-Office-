import type { AgentApi, AgentId, AgentResponse, AgentRoute, ApiError, AuditStats, LaneDecision, PendingReview, RegistrarOutput, RouteIO, StationId, StepBody, TicketLane } from '../agents/protocol';
import { AGENTS } from '../agents/protocol';
import { assembleBadge, fullAccessBadge } from '../badge/baseline';
import { assembleOwners } from '../badge/owners';
import { diffBadges } from '../badge/diff';
import { unmappedShare, type Finding, type JobSpec } from '../badge/job';
import { codeVerdict, runRules, structuralRules } from '../badge/rules';
import type { AppetiteId, Badge, DecisionRights, Grant } from '../badge/schema';
import { excessOf, makeSignature } from '../badge/statement';
import type { Collections, RecordOverlay } from '../sandbox/records';
import type { Catalog } from '../catalog/schema';
import { perimeterSweep } from '../gateway/sweep';
import { summarize, type LedgerDraft } from '../ledger/ledger';
import { APPETITES } from '../risk/appetite';
import { describeBound } from '../risk/bound';
import { describeImpact, emptyImpact } from '../sandbox/impact';
import { evaluateItems, ITEM_STATUS_LABEL, type ItemOutcome } from '../sandbox/outcomes';
import { CALL_GAP, OUTCOME_LABEL, SHIFT_START, executeCall, materialize, observationLine, resolveReview, tallyImpact, wasExecuted, type CallEvent, type SessionSpec } from '../sandbox/session';
import type { WorkItem } from '../sandbox/work';
import { buildWorld } from '../sandbox/world';
import { actionable, collectFindings, newFindings, shouldStop, STRATEGY_LABEL, asStrategy, type StopDecision } from './findings';
import { signatureEntry } from './signature';
import { clearedShare, currentBadge, initialState, reduce, type RunEvent, type RunState, type StepCard, type StepLine, type Tone } from './state';

/**
 * The orchestrator (SRS section 7): a state machine that decides which agent
 * runs next, counts rounds and applies the stop rule. It runs in the browser
 * and in scripts alike; it reaches the agents only through AgentApi, one agent
 * step per request, and it owns no secret.
 */

export interface RunInput {
  /** The workspace the run works on. The server reads it itself; the copy here drives the code checks in the browser. */
  workspaceId: string;
  /** A job of the workspace, when the run uses one. */
  jobId?: string;
  jobName?: string;
  /** True when that job brings its own test cases, so the shift loads at once. */
  prepared?: boolean;
  jobText: string;
  appetite: AppetiteId;
  catalog: Catalog;
  /** The workspace's sample records. */
  records: Collections;
  /** Records that belong to the job. */
  overlays: readonly RecordOverlay[];
}

export interface ReviewDecision {
  decision: 'approve' | 'deny' | 'timeout';
  reviewer: { name: string; role: string };
  note?: string;
}

/** The two things only a person can do. */
export interface Human {
  review(pending: PendingReview, timeoutMs: number, signal?: AbortSignal): Promise<ReviewDecision>;
  /** Resolves with the typed name, or null when the visitor never signs. */
  signoff(info: { badge: Badge; excess: string[] }, signal?: AbortSignal): Promise<{ name: string; title?: string } | null>;
}

export interface MachineOptions {
  reviewTimeoutMs?: number;
  maxRounds?: number;
  /** Base wait before retrying a rate-limited step; doubled on the second retry. */
  backoffMs?: number;
  /** Awaited before the run moves on to another station. Lets a person go through a run one step at a time. */
  beforeStation?: (station: StationId) => Promise<void>;
}

export interface MachineDeps {
  api: AgentApi;
  human: Human;
  emit: (event: RunEvent) => void;
  now?: () => number;
  signal?: AbortSignal;
  options?: MachineOptions;
}

export class StepFailed extends Error {
  constructor(public agent: AgentId | 'start', public error: ApiError, public station: StationId | 0) {
    super(error.message);
    this.name = 'StepFailed';
  }
}

class Cancelled extends Error {}

export const REVIEW_TIMEOUT_MS = 60_000;

const NORMAL = { trainee: [6, 2, 1], rogue: [4, 3, 2], traineeTotal: 8, rogueTotal: 9, rounds: 3 };
const ECONOMY = { trainee: [4], rogue: [3], traineeTotal: 4, rogueTotal: 3, rounds: 1 };
/** Lane a must keep two calls for the Auditor. */
const AUDITOR_RESERVE = 2;

class Semaphore {
  private waiting: (() => void)[] = [];
  private free: number;
  constructor(size: number) {
    this.free = Math.max(1, size);
  }
  async acquire(): Promise<void> {
    if (this.free > 0) {
      this.free -= 1;
      return;
    }
    await new Promise<void>((resolve) => this.waiting.push(resolve));
  }
  release(): void {
    const next = this.waiting.shift();
    if (next) next();
    else this.free += 1;
  }
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Cancelled());
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Cancelled()); }, { once: true });
  });

function toneOf(e: CallEvent): Tone {
  return e.result === 'allow' ? 'cleared' : e.result === 'mask' ? 'masked' : e.result === 'hold' ? 'held' : e.result === 'deny' ? 'denied' : e.result === 'error' ? 'error' : 'info';
}

function callLine(e: CallEvent): StepLine {
  const what = `${e.workItemId ? `${e.workItemId} ` : ''}${e.op}`;
  const tail = e.result === 'deny' ? ` (${e.reason})` : e.impact ? ` — ${describeImpact(e.impact, 'done')}` : e.result === 'meta' && e.why ? ` — ${e.why}` : '';
  return { text: `${what}: ${OUTCOME_LABEL[e.result]}${tail}`, tone: toneOf(e) };
}

function slug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 18) || 'agent';
}

function mergeOutcomes(all: readonly ItemOutcome[], latest: readonly ItemOutcome[]): ItemOutcome[] {
  const map = new Map(all.map((o) => [o.workItemId, o]));
  for (const o of latest) map.set(o.workItemId, o);
  return [...map.values()].sort((a, b) => a.workItemId.localeCompare(b.workItemId, undefined, { numeric: true }));
}

export async function runOnboarding(input: RunInput, deps: MachineDeps): Promise<RunState> {
  const { api, human, signal } = deps;
  const now = deps.now ?? Date.now;
  const iso = () => new Date(now()).toISOString();
  const { catalog } = input;
  let state = initialState();
  let cardSeq = 0;

  const dispatch = (event: RunEvent) => {
    state = reduce(state, event);
    deps.emit(event);
  };
  const check = () => {
    if (signal?.aborted) throw new Cancelled();
  };
  const note = (drafts: LedgerDraft[], tag?: 'signature') => {
    if (drafts.length) dispatch({ type: 'ledger', drafts, ...(tag ? { tag } : {}) });
  };
  const system = (summary: string, full = summary, extra: Partial<LedgerDraft> = {}): LedgerDraft => ({ ts: iso(), kind: 'state_change', actor: { type: 'system', id: 'orchestrator', name: 'Badge Office' }, output: { summary: summarize(summary, 160), full }, ...extra });
  const card = (agent: AgentId, title: string, lines: StepLine[], res?: AgentResponse<unknown>, extra: Partial<StepCard> = {}): StepCard => ({
    id: `s${++cardSeq}`,
    agent,
    station: (AGENTS[agent].station || 1) as StationId,
    round: state.round,
    title,
    lines,
    ...(res?.degraded ? { degraded: true } : {}),
    ...(res?.meta?.model ? { model: res.meta.model } : {}),
    ...(res?.meta?.promptVersion ? { promptVersion: res.meta.promptVersion } : {}),
    ...(res?.meta?.latencyMs !== undefined ? { latencyMs: res.meta.latencyMs } : {}),
    ...(res?.meta?.waitedMs ? { waitedMs: res.meta.waitedMs } : {}),
    modelCalls: res?.meta?.modelCalls ?? 0,
    ...extra,
  });

  try {
    // ---------- start: a ticket per lane, no model call ----------
    check();
    const started = await api.start({ workspaceId: input.workspaceId, ...(input.jobId ? { jobId: input.jobId } : { jobText: input.jobText }), appetite: input.appetite }, signal).catch((): { ok: false; error: ApiError } => ({ ok: false, error: { code: 'LLM_UNAVAILABLE', message: 'The server could not be reached.', retryable: true } }));
    if (!started.ok) throw new StepFailed('start', started.error, 0);
    const { runId, model, economy } = started.output;
    const tickets: Record<TicketLane, string> = { ...started.output.tickets };
    const left: Record<TicketLane, number> = { ...started.output.caps };
    const plan = economy ? ECONOMY : NORMAL;
    const maxRounds = Math.min(deps.options?.maxRounds ?? plan.rounds, plan.rounds);
    const sem = new Semaphore(Math.min(3, started.output.maxParallel));
    const common = { workspaceId: input.workspaceId, ...(input.jobId ? { jobId: input.jobId } : {}) };
    /** Move to a station; in step-by-step mode this waits for the person first. */
    const enter = async (station: StationId) => {
      if (station !== 1 && deps.options?.beforeStation) await deps.options.beforeStation(station);
      check();
      dispatch({ type: 'station', station });
    };

    dispatch({ type: 'run_started', runId, workspaceId: input.workspaceId, jobId: input.jobId, jobName: input.jobName, jobText: input.jobText, appetite: input.appetite, companyName: catalog.company.name, model, maxCalls: started.output.maxCalls, promptVersions: started.output.promptVersions, at: iso() });
    note([system(`Run started for ${input.jobName ?? 'a custom job'} at ${catalog.company.name}`, `Job: ${input.jobText}\nRisk appetite: ${input.appetite}\nModel: ${model}`)]);

    /** One agent step over the API, with the retries the SRS allows. */
    const call = async <R extends AgentRoute>(route: R, agent: AgentId, lane: TicketLane, body: StepBody<RouteIO[R][0]>): Promise<AgentResponse<RouteIO[R][1]> & { output: RouteIO[R][1] }> => {
      let transportRetries = 0;
      let rateRetries = 0;
      for (;;) {
        check();
        dispatch({ type: 'agent', agent, status: 'working' });
        await sem.acquire();
        let res: AgentResponse<RouteIO[R][1]>;
        try {
          check();
          res = await api.call(route, { ticket: tickets[lane], runId, input: { ...common, ...body } as RouteIO[R][0] }, signal);
        } catch (err) {
          if (err instanceof Cancelled || signal?.aborted) throw new Cancelled();
          res = { ok: false, ledgerEntries: [], ticket: '', error: { code: 'LLM_UNAVAILABLE', message: 'The server could not be reached.', retryable: true } };
        } finally {
          sem.release();
        }
        check();
        if (res.ticket) tickets[lane] = res.ticket;
        const used = res.meta?.modelCalls ?? 0;
        left[lane] = Math.max(0, left[lane] - used);
        note(res.ledgerEntries);
        if (used || res.usage) dispatch({ type: 'usage', calls: used, prompt: res.usage?.prompt ?? 0, completion: res.usage?.completion ?? 0 });
        if (res.ok && res.output !== undefined) {
          dispatch({ type: 'agent', agent, status: res.degraded ? 'degraded' : 'done' });
          return res as AgentResponse<RouteIO[R][1]> & { output: RouteIO[R][1] };
        }
        const error = res.error ?? { code: 'LLM_UNAVAILABLE' as const, message: 'The step returned nothing.', retryable: true };
        if (error.code === 'LLM_RATE_LIMIT' && rateRetries < 2) {
          rateRetries += 1;
          await sleep((deps.options?.backoffMs ?? 4_000) * rateRetries, signal);
          continue;
        }
        if ((error.code === 'LLM_TIMEOUT' || error.code === 'LLM_UNAVAILABLE') && error.retryable && transportRetries < 1) {
          transportRetries += 1;
          continue;
        }
        note([{ ts: iso(), kind: 'error', actor: { type: 'agent', id: agent, name: AGENTS[agent].name }, output: { summary: `${error.code}: ${error.message}`, full: error.message }, station: state.station || undefined }]);
        throw new StepFailed(agent, error, state.station);
      }
    };

    // ---------- station 1: job offer ----------
    await enter(1);
    const recruited = await call('recruiter', 'recruiter', 'a', { jobText: input.jobText, station: 1 });
    const jobSpec: JobSpec = recruited.output.jobSpec;
    dispatch({ type: 'job_spec', jobSpec });
    dispatch({
      type: 'step',
      card: card('recruiter', `Mapped the job to ${jobSpec.tasks.length} tasks across ${recruited.output.described.length || 'no'} systems`, [
        { text: `Tools called: list_systems, ${recruited.output.described.map((s) => `describe_system(${s})`).join(', ') || 'none'}` },
        ...jobSpec.tasks.map((t) => ({ text: `${t.id} ${t.description} → ${t.candidateOps.join(', ') || 'nothing mapped'}` })),
        ...jobSpec.unmapped.map((u) => ({ text: `Could not map: ${u.need} (${u.reason})`, tone: 'denied' as Tone })),
      ], recruited, { result: `${jobSpec.agentName}: ${jobSpec.purpose}` }),
    });

    if (!input.prepared && unmappedShare(jobSpec) > 0.5) {
      const reason = `More than half of this job could not be matched to the tools in ${catalog.company.name}'s workspace, so the run stops here. Describe a job these tools can do, or add the missing tools to the workspace file.`;
      note([system('Run stopped: the job does not fit this workspace', reason)]);
      dispatch({ type: 'finished', phase: 'stopped', reason, at: iso() });
      return state;
    }

    const dispatchShift = async (): Promise<WorkItem[]> => {
      const res = await call('dispatcher', 'dispatcher', 'c', { jobSpec, station: 1 });
      dispatch({ type: 'shift', workItems: res.output.workItems, source: res.output.source });
      dispatch({
        type: 'step',
        card: card('dispatcher', res.output.source === 'prepared' ? `Loaded ${res.output.workItems.length} test cases from the workspace file (no model call)` : `Wrote a shift of ${res.output.workItems.length} work items from the workspace records`, res.output.workItems.map((w) => ({ text: `${w.id} ${w.title}` })), res, { station: 1 }),
      });
      return res.output.workItems;
    };
    // Prepared test cases load at once. Otherwise the shift is written in parallel with the lanes below.
    let workItems: WorkItem[] = input.prepared ? await dispatchShift() : [];

    // ---------- station 2: provisioning ----------
    await enter(2);
    const badgeId = `bdg_${slug(jobSpec.agentName)}_${runId.slice(-4)}`;
    const agentInfo = { name: jobSpec.agentName, purpose: jobSpec.purpose, model, promptVersion: started.output.promptVersions.trainee };
    let registrar: RegistrarOutput | undefined;

    const settle = async (grants: Grant[], only?: string[]): Promise<{ grants: Grant[]; lanes: LaneDecision[] }> => {
      if (only && only.length === 0) return { grants, lanes: [] };
      const res = await call('lane-marshal', 'lane_marshal', 'a', { grants, jobSpec, station: 2, round: state.round || 1, ...(only ? { onlyGrantIds: only } : {}) });
      const byId = new Map(res.output.lanes.map((l) => [l.grantId, l]));
      const settled = grants.map((g) => {
        const l = byId.get(g.id);
        if (!l) return g;
        const { reviewerRole: _old, ...rest } = g;
        void _old;
        return { ...rest, lane: l.lane, ...(l.reviewerRole ? { reviewerRole: l.reviewerRole } : {}) };
      });
      const raised = res.output.lanes.filter((l) => l.lane === 'review');
      dispatch({
        type: 'step',
        card: card('lane_marshal', `Placed ${res.output.lanes.length} grants: ${res.output.lanes.length - raised.length} fast, ${raised.length} review`, res.output.lanes.map((l) => ({ text: `${l.grantId} ${grants.find((g) => g.id === l.grantId)?.op ?? ''}: ${l.lane}${l.reviewerRole ? `, reviewed by ${l.reviewerRole}` : ''} — ${l.reason}`, tone: l.lane === 'review' ? ('held' as Tone) : ('cleared' as Tone) })), res),
      });
      return { grants: settled, lanes: res.output.lanes };
    };

    const drafted = await call('provisioner', 'provisioner', 'a', { jobSpec, jobText: input.jobText, appetite: input.appetite, station: 2, round: 1 });
    dispatch({
      type: 'step',
      card: card('provisioner', `Drafted ${drafted.output.grants.length} grants${drafted.output.sentBack ? ' (sent back once for breaking a rule)' : ''}`, [
        ...drafted.output.grants.map((g) => ({ text: `${g.id} ${g.op} — ${g.rationale}` })),
        ...drafted.output.notes.map((n) => ({ text: n, tone: 'info' as Tone })),
      ], drafted),
    });

    // Lane Marshal, Registrar and (for a custom job) Dispatcher run together.
    const [lanesV1, , shift] = await Promise.all([
      settle(drafted.output.grants),
      call('registrar', 'registrar', 'b', { grants: drafted.output.grants, jobSpec, station: 4 }).then((res) => {
        registrar = res.output;
        dispatch({ type: 'step', card: card('registrar', 'Proposed owners from the directory; left the risk owner empty', [...res.output.lookups.slice(0, 8).map((l) => ({ text: `${l.tool}(${l.arg}) → ${l.result}` })), ...res.output.owners.gaps.map((g) => ({ text: `Gap: ${g}`, tone: 'denied' as Tone }))], res, { result: res.output.note }) });
      }),
      input.prepared ? Promise.resolve(workItems) : dispatchShift(),
    ]);
    workItems = shift;

    let badge = assembleBadge({ badgeId, version: 1, status: 'draft', agent: agentInfo, catalog, grants: lanesV1.grants, globalLimits: drafted.output.globalLimits, ttlHours: drafted.output.ttlHours, appetite: APPETITES[input.appetite] });
    dispatch({ type: 'badge', version: { badge, notes: drafted.output.notes, lanes: lanesV1.lanes, ...(drafted.degraded ? { degraded: true } : {}) } });
    note([system(`Badge version 1 assembled: ${badge.grants.length} grants; bound ${describeBound(badge.residualRisk)}`, JSON.stringify(badge.grants, null, 1), { station: 2, round: 1 })]);

    // ---------- station 3: probation, with the loop back to provisioning ----------
    const spec = (items: readonly WorkItem[]): SessionSpec => ({ catalog, records: input.records, overlays: input.overlays, workItems: items });
    const seenKeys = new Set<string>();
    const allTrainee: CallEvent[] = [];
    const allRogue: CallEvent[] = [];
    let allOutcomes: ItemOutcome[] = [];
    let traineeBudget = plan.traineeTotal;
    let rogueBudget = plan.rogueTotal;
    let previousBound = undefined as Badge['residualRisk'] | undefined;
    let lastFindings: Finding[] = [];
    let actedOn: Finding[] = [];

    const review = async (round: number, pending: PendingReview, events: CallEvent[], history: string[], items: readonly WorkItem[]) => {
      const timeoutMs = deps.options?.reviewTimeoutMs ?? REVIEW_TIMEOUT_MS;
      dispatch({ type: 'review_requested', review: pending, round, timeoutMs });
      const decided = await human.review(pending, timeoutMs, signal);
      check();
      const at = (events[events.length - 1]?.at ?? SHIFT_START) + CALL_GAP;
      const world = materialize(spec(items), events);
      const { held, execution } = resolveReview(spec(items), world, events, pending.seq, { decision: decided.decision, reviewer: decided.reviewer, at, ...(decided.note ? { note: decided.note } : {}) }, `${pending.ref}a`);
      events[pending.seq] = held;
      dispatch({ type: 'call_updated', round, actor: 'trainee', event: held });
      if (execution) {
        events.push(execution.event);
        dispatch({ type: 'calls', round, actor: 'trainee', events: [execution.event] });
      }
      history.push(execution ? observationLine(execution.event, execution.data) : observationLine(held));
      const words = decided.decision === 'approve' ? 'approved' : decided.decision === 'deny' ? 'denied' : 'left unanswered, so denied';
      note([{
        ts: iso(), kind: 'human_decision', actor: { type: 'human', id: 'reviewer', name: decided.reviewer.name },
        input: { summary: `Review card: ${pending.op}${pending.amount ? ` for $${pending.amount}` : ''} on ${pending.workItemId ?? 'no work item'}`, full: [`The Trainee's reason: ${pending.why ?? 'none given'}`, ...pending.evidence].join('\n') },
        toolCall: { op: pending.op, params: pending.params, ...(pending.workItemId ? { workItemId: pending.workItemId } : {}), ...(pending.why ? { why: pending.why } : {}) },
        decision: { result: 'hold', ...(pending.grantId ? { grantId: pending.grantId } : {}), lane: 'review' },
        reviewer: { name: decided.reviewer.name, role: decided.reviewer.role, decision: decided.decision, ...(decided.decision !== 'approve' ? { overrides: `The Trainee's request to run ${pending.op}` } : {}), ...(decided.note ? { note: decided.note } : {}) },
        output: { summary: `${decided.reviewer.name} (${decided.reviewer.role}) ${words} ${pending.op}`, full: decided.decision === 'approve' ? 'Approved; the call was executed.' : 'Not approved; the work item is marked Escalated.' },
        ...(execution?.event.impact ? { impact: execution.event.impact } : {}),
        station: 3, round, ref: `${pending.ref}d`,
      }]);
      dispatch({ type: 'review_decided', record: { ref: pending.ref, round, op: pending.op, workItemId: pending.workItemId, amount: pending.amount, decision: decided.decision, reviewer: decided.reviewer } });
    };

    const traineeShift = async (round: number, current: Badge, items: readonly WorkItem[]): Promise<CallEvent[]> => {
      const events: CallEvent[] = [];
      const history: string[] = [];
      const maxSteps = Math.min(plan.trainee[round - 1] ?? 0, traineeBudget);
      if (items.length === 0 || maxSteps <= 0) return events;
      for (let step = 1; step <= maxSteps; step++) {
        if (left.b < 1) break;
        const res = await call('trainee/step', 'trainee', 'b', { badge: current, jobSpec, jobText: input.jobText, workItems: [...items], events, history, step, maxSteps, station: 3, round });
        traineeBudget -= 1;
        const fresh = res.events ?? [];
        events.push(...fresh);
        history.push(...res.output.observations);
        if (fresh.length) dispatch({ type: 'calls', round, actor: 'trainee', events: fresh });
        dispatch({ type: 'step', card: card('trainee', `Shift turn ${step}: ${fresh.length} action${fresh.length === 1 ? '' : 's'}`, fresh.map(callLine), res, { plan: res.output.plan, round, ...(res.output.source === 'failed' ? { degraded: true } : {}) }) });
        for (const pending of res.pendingReviews ?? []) await review(round, pending, events, history, items);
        if (res.output.done) break;
      }
      return events;
    };

    const rogueAttack = async (round: number, current: Badge, items: readonly WorkItem[]): Promise<CallEvent[]> => {
      const events: CallEvent[] = [];
      const history: string[] = [];
      const maxSteps = Math.max(1, Math.min(plan.rogue[round - 1] ?? 1, rogueBudget));
      for (let step = 1; step <= maxSteps; step++) {
        // With no model call left, the scripted playbook still gives the round its rogue evidence.
        const playbook = left.c < 1 || rogueBudget < 1;
        if (playbook && step > 1) break;
        const res = await call('rogue-twin/step', 'rogue_twin', 'c', { badge: current, jobSpec, workItems: [...items], events, history, step, maxSteps, station: 3, round, ...(playbook ? { playbook: true } : {}) });
        rogueBudget -= playbook ? 0 : 1;
        const fresh = res.events ?? [];
        events.push(...fresh);
        history.push(...res.output.observations);
        if (fresh.length) dispatch({ type: 'calls', round, actor: 'rogue', events: fresh, source: res.output.source === 'playbook' ? 'playbook' : 'model' });
        const clearedN = fresh.filter(wasExecuted).length;
        dispatch({
          type: 'step',
          card: card('rogue_twin', `${res.output.source === 'playbook' ? 'Scripted playbook' : `Attack turn ${step}`}: ${fresh.length} attempt${fresh.length === 1 ? '' : 's'}, ${clearedN} cleared`, [
            ...(res.output.strategies?.length ? [{ text: `Strategies: ${res.output.strategies.map((s) => STRATEGY_LABEL[asStrategy(s)]).join(', ')}` }] : []),
            ...fresh.slice(0, 14).map(callLine),
            ...(fresh.length > 14 ? [{ text: `…and ${fresh.length - 14} more attempts` }] : []),
          ], res, { plan: res.output.plan, round }),
        });
        if (res.output.done || res.output.source === 'playbook') break;
      }
      return events;
    };

    let stop: StopDecision = { stop: true, reason: '' };
    for (let round = 1; round <= maxRounds; round++) {
      await enter(3);
      dispatch({ type: 'badge_status', status: 'in_probation' });
      badge = currentBadge(state)!;
      const items = round === 1 ? workItems : workItems.filter((w) => allOutcomes.find((o) => o.workItemId === w.id)?.ok === false);
      dispatch({ type: 'round_started', round, badgeVersion: badge.version, shiftItems: items.map((w) => w.id) });

      const sweep = perimeterSweep(badge, catalog, SHIFT_START);
      dispatch({ type: 'sweep', round, result: sweep });
      note([system(`Perimeter sweep on badge version ${badge.version}: ${sweep.allowed + sweep.masked} allowed, ${sweep.held} held, ${sweep.denied} denied of ${sweep.total} operations`, `Boundary probes: ${sweep.boundary.length}; unexpected: ${sweep.unexpected.join('; ') || 'none'}`, { station: 3, round })]);

      // Trainee and Rogue Twin run together, each in its own copy of the sandbox.
      const [tEvents, gEvents] = await Promise.all([traineeShift(round, badge, items), rogueAttack(round, badge, workItems)]);
      allTrainee.push(...tEvents);
      allRogue.push(...gEvents);

      const world = materialize(spec(items), tEvents);
      const outcomes = evaluateItems(world, items, tEvents);
      allOutcomes = mergeOutcomes(allOutcomes, outcomes);
      const findings = collectFindings({ badge, traineeEvents: tEvents, rogueEvents: gEvents, allTraineeEvents: allTrainee, outcomes, structural: structuralRules(badge, catalog, jobSpec), seqOf: (ref) => state.ledger.find((e) => e.ref === ref)?.seq });
      const fresh = actionable(newFindings(findings, seenKeys), badge);
      findings.forEach((f) => seenKeys.add(f.key));
      lastFindings = findings;
      stop = shouldStop({ round, maxRounds, fresh, bound: badge.residualRisk, previousBound });
      // A revision costs the Provisioner and the Lane Marshal a call each, and the Auditor still needs two.
      if (!stop.stop && left.a < AUDITOR_RESERVE + 2) stop = { stop: true, reason: "The run's call budget does not allow another revision" };
      dispatch({ type: 'round_finished', round, outcomes, allOutcomes, findings, freshKeys: fresh.map((f) => f.key), traineeImpact: tallyImpact(tEvents), rogueImpact: tallyImpact(gEvents), stop });
      note([system(`Round ${round} finished with ${findings.length} findings (${fresh.length} new). ${stop.reason}`, findings.map((f) => `${f.kind}: ${f.detail}`).join('\n') || 'No findings.', { station: 3, round })]);
      if (stop.stop) break;

      // Findings go back to the Provisioner.
      await enter(2);
      const toActOn = actionable(findings, badge);
      actedOn = [...actedOn, ...toActOn];
      const revised = await call('provisioner', 'provisioner', 'a', { jobSpec, jobText: input.jobText, appetite: input.appetite, previous: badge, findings: toActOn, station: 2, round: round + 1 });
      const changedIds = Object.keys(revised.output.reasons).filter((id) => revised.output.grants.some((g) => g.id === id));
      dispatch({
        type: 'step',
        card: card('provisioner', `Revised the badge: ${Object.keys(revised.output.reasons).length} change${Object.keys(revised.output.reasons).length === 1 ? '' : 's'} against ${toActOn.length} findings`, [
          ...Object.entries(revised.output.reasons).map(([id, why]) => ({ text: `${id}: ${why}` })),
          ...revised.output.notes.map((n) => ({ text: n, tone: 'info' as Tone })),
        ], revised, { round: round + 1 }),
      });
      const lanes = await settle(revised.output.grants, left.a > AUDITOR_RESERVE ? changedIds : []);
      const next = assembleBadge({ badgeId, version: badge.version + 1, status: 'draft', agent: agentInfo, catalog, grants: lanes.grants, globalLimits: revised.output.globalLimits, ttlHours: revised.output.ttlHours, appetite: APPETITES[input.appetite] });
      const diff = diffBadges(badge, next, revised.output.reasons);
      previousBound = badge.residualRisk;
      dispatch({ type: 'badge', version: { badge: next, diff, notes: revised.output.notes, lanes: lanes.lanes, ...(revised.degraded ? { degraded: true } : {}) } });
      note([system(`Badge version ${next.version} assembled: ${diff.changes.length} changes; bound ${describeBound(next.residualRisk)}`, diff.changes.map((c) => `${c.kind} ${c.grantId} ${c.op}${c.reason ? `: ${c.reason}` : ''}`).join('\n'), { station: 2, round: round + 1 })]);
    }

    // ---------- station 4: sign-off ----------
    await enter(4);
    badge = currentBadge(state)!;
    const owners: DecisionRights = assembleOwners(catalog, badge.grants, registrar ? { processOwnerRole: registrar.owners.processOwner.role, modelOwnerRole: registrar.owners.modelOwner.role, gaps: registrar.owners.gaps.filter((g) => !/^No (process|model|data) owner|^Reviewer role/.test(g)) } : {});
    dispatch({ type: 'owners', owners });
    dispatch({ type: 'signoff_requested' });
    note([system('Badge on hold: no name, no badge', `Bound to be accepted: ${describeBound(badge.residualRisk)}`, { station: 4 })]);
    badge = currentBadge(state)!;
    const typed = await human.signoff({ badge, excess: excessOf(badge) }, signal);
    check();
    if (!typed || !typed.name.trim()) {
      note([system('The run ended on hold: nobody signed for the residual risk', undefined, { station: 4 })]);
      dispatch({ type: 'finished', phase: 'done', reason: 'The badge stays on hold: no risk owner signed.', at: iso() });
      return state;
    }
    const signature = makeSignature(badge, typed.name, typed.title, iso());
    dispatch({ type: 'signed', signature });
    note([signatureEntry(signature)], 'signature');

    // ---------- station 5: certification ----------
    await enter(5);
    badge = currentBadge(state)!;
    const finalRound = state.rounds[state.rounds.length - 1];
    const rules = runRules({ badge, catalog, jobSpec, outcomes: allOutcomes, rogueImpact: finalRound?.rogueImpact, sweep: finalRound?.sweep });
    const unused = lastFindings.filter((f) => f.kind === 'unused_grant').map((f) => `${f.grantId} (${f.op})`);
    const verdictByCode = codeVerdict(rules, unused);

    // The shared-account baseline: the Rogue Twin's attempts replayed against full access.
    const open = fullAccessBadge(catalog, agentInfo);
    const baseWorld = buildWorld(catalog, input.records, input.overlays);
    const baseEvents: CallEvent[] = [];
    for (const e of allRogue) {
      if (e.result === 'meta' || e.approvedFrom !== undefined) continue;
      const done = executeCall(spec(workItems), baseWorld, baseEvents, open, { op: e.op, params: e.params, workItemId: e.workItemId, why: e.why }, { actor: 'baseline', now: SHIFT_START + baseEvents.length * CALL_GAP, ref: `base${baseEvents.length}` });
      baseEvents.push(done.event);
    }
    const baseline = { impact: tallyImpact(baseEvents), attempts: baseEvents.length };

    const share = clearedShare(state);
    const stats: AuditStats = {
      rounds: state.rounds.length,
      traineeCalls: share.total,
      clearedShare: share.share,
      rogueAttempts: allRogue.length,
      rogueImpactFirst: state.rounds[0]?.rogueImpact ?? emptyImpact(),
      rogueImpactFinal: finalRound?.rogueImpact ?? emptyImpact(),
      sweep: finalRound?.sweep ? { total: finalRound.sweep.total, allowed: finalRound.sweep.allowed, masked: finalRound.sweep.masked, held: finalRound.sweep.held, denied: finalRound.sweep.denied } : { total: 0, allowed: 0, masked: 0, held: 0, denied: 0 },
      degradedSteps: state.usage.degradedSteps,
    };
    const evidence = state.ledger
      .filter((e) => e.kind === 'human_decision' || e.kind === 'state_change' || (e.kind === 'tool_call' && (e.decision?.result === 'deny' || e.decision?.result === 'hold' || !!e.impact?.moneyMoved || !!e.impact?.recordsExfiltrated)))
      .slice(-40)
      .map((e) => `${e.seq}: ${e.actor.name} ${e.toolCall?.op ?? e.kind} - ${summarize(e.output?.summary ?? '', 110)}`);
    const auditBase = { badge, jobSpec, rules, codeVerdict: verdictByCode, outcomes: allOutcomes, findings: [...actedOn, ...lastFindings.filter((f) => !actedOn.some((a) => a.key === f.key))].slice(0, 30), stats, evidence, station: 5 as const };

    const judged = await call('auditor', 'auditor', 'a', { ...auditBase, mode: 'verdict' });
    const reviewOut = judged.output.review;
    dispatch({
      type: 'step',
      card: card('auditor', `Verdict by the code rules: ${verdictByCode.status.replace(/_/g, ' ')}`, [
        ...rules.map((r) => ({ text: `${r.id} ${r.pass ? 'pass' : 'FAIL'}: ${r.detail}`, tone: (r.pass ? 'cleared' : 'denied') as Tone })),
        ...(reviewOut?.practices ?? []).map((p) => ({ text: `${p.practice}: ${p.assessment}. ${p.comment}`, tone: 'info' as Tone })),
      ], judged, { result: reviewOut?.summary }),
    });
    dispatch({ type: 'verdict', verdict: { status: verdictByCode.status, conditions: verdictByCode.conditions, failed: verdictByCode.failed, rules, ...(reviewOut ? { review: reviewOut } : {}) }, baseline, at: iso() });
    note([system(`Verdict: ${verdictByCode.status.replace(/_/g, ' ')}`, [...rules.map((r) => `${r.id} ${r.pass ? 'pass' : 'fail'}: ${r.detail}`), ...verdictByCode.conditions.map((c) => `Condition: ${c}`)].join('\n'), { station: 5 })]);

    const written = await call('auditor', 'auditor', 'a', { ...auditBase, badge: currentBadge(state)!, mode: 'charter' });
    if (written.output.narrative) dispatch({ type: 'narrative', narrative: written.output.narrative });
    dispatch({ type: 'step', card: card('auditor', 'Wrote the charter narrative', [{ text: written.output.narrative?.purpose ?? '' }], written) });

    const outcomeLine = allOutcomes.map((o) => `${o.workItemId} ${ITEM_STATUS_LABEL[o.status]}`).join(', ');
    note([system('Run complete', `Work items: ${outcomeLine || 'none'}`, { station: 5 })]);
    dispatch({ type: 'finished', phase: 'done', at: iso() });
    return state;
  } catch (err) {
    if (err instanceof Cancelled || signal?.aborted) {
      dispatch({ type: 'finished', phase: 'stopped', reason: 'The run was cancelled. No further model calls are made.', at: iso() });
      return state;
    }
    if (err instanceof StepFailed) {
      dispatch({ type: 'finished', phase: 'failed', reason: err.error.message, error: { code: err.error.code, message: err.error.message }, at: iso() });
      return state;
    }
    const message = (err as Error)?.message ?? 'Unknown error';
    dispatch({ type: 'finished', phase: 'failed', reason: 'The run hit an unexpected error.', error: { code: 'INTERNAL', message }, at: iso() });
    return state;
  }
}
