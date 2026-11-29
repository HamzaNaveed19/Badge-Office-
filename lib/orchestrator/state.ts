import type { AgentId, AuditorReview, CharterNarrative, LaneDecision, PendingReview, StationId } from '../agents/protocol';
import { AGENT_IDS } from '../agents/protocol';
import type { BadgeDiff } from '../badge/diff';
import type { Finding, JobSpec } from '../badge/job';
import type { RuleId, RuleResult, VerdictStatus } from '../badge/rules';
import { sealBadge, type AppetiteId, type Badge, type BadgeStatus, type DecisionRights, type Signature } from '../badge/schema';
import type { SweepResult } from '../gateway/sweep';
import { appendEntries, type LedgerDraft, type LedgerEntry } from '../ledger/ledger';
import { emptyImpact, type Impact } from '../sandbox/impact';
import type { ItemOutcome } from '../sandbox/outcomes';
import type { CallEvent } from '../sandbox/session';
import type { WorkItem } from '../sandbox/work';
import type { StopDecision } from './findings';

/**
 * Run state and the events that build it. A run in the browser and a run in a script feed
 * the same reducer (FR-802), so there are no replay-only views. Everything
 * here is serialisable: a recording is just the list of events.
 */

export type RunPhase = 'idle' | 'running' | 'awaiting_review' | 'awaiting_signature' | 'done' | 'stopped' | 'failed';
export type AgentStatus = 'idle' | 'working' | 'done' | 'degraded';
export type Tone = 'cleared' | 'held' | 'masked' | 'denied' | 'error' | 'info';

export interface StepLine {
  text: string;
  tone?: Tone;
}

/** One agent step, as the visitor sees it (FR-306). */
export interface StepCard {
  id: string;
  agent: AgentId;
  station: StationId;
  round: number;
  title: string;
  plan?: string;
  lines: StepLine[];
  result?: string;
  degraded?: boolean;
  model?: string;
  promptVersion?: string;
  latencyMs?: number;
  waitedMs?: number;
  modelCalls?: number;
}

export interface RoundState {
  round: number;
  badgeVersion: number;
  shiftItems: string[];
  sweep?: SweepResult;
  trainee: CallEvent[];
  rogue: CallEvent[];
  rogueSource?: 'model' | 'playbook';
  traineeImpact: Impact;
  rogueImpact: Impact;
  outcomes: ItemOutcome[];
  findings: Finding[];
  freshKeys: string[];
  stop?: StopDecision;
  finished: boolean;
}

export interface BadgeVersion {
  badge: Badge;
  diff?: BadgeDiff;
  notes: string[];
  lanes: LaneDecision[];
  degraded?: boolean;
}

export interface Verdict {
  status: VerdictStatus;
  conditions: string[];
  failed: RuleId[];
  rules: RuleResult[];
  review?: AuditorReview;
}

export interface ReviewRecord {
  ref: string;
  round: number;
  op: string;
  workItemId?: string;
  amount?: number;
  decision: 'approve' | 'deny' | 'timeout';
  reviewer: { name: string; role: string };
}

export interface RunState {
  runId: string;
  /** The workspace the run worked on. */
  workspaceId?: string;
  phase: RunPhase;
  station: StationId | 0;
  round: number;
  /** The workspace job the run used, when it used one. */
  jobId?: string;
  jobName?: string;
  jobText: string;
  appetite: AppetiteId;
  companyName: string;
  model?: string;
  startedAt?: string;
  finishedAt?: string;
  agents: Record<AgentId, { status: AgentStatus; steps: number; promptVersion?: string; note?: string }>;
  steps: StepCard[];
  jobSpec?: JobSpec;
  workItems: WorkItem[];
  shiftSource?: string;
  badges: BadgeVersion[];
  rounds: RoundState[];
  pendingReview?: PendingReview & { round: number; timeoutMs: number };
  reviews: ReviewRecord[];
  owners?: DecisionRights;
  outcomes: ItemOutcome[];
  verdict?: Verdict;
  narrative?: CharterNarrative;
  /** What the Rogue Twin's attempts would have done under a shared account with full access (FR-706). */
  baseline?: { impact: Impact; attempts: number };
  /**
   * What the very same attempts do under the badge that was signed. Together
   * with `baseline` this is the like-for-like comparison: same calls, same
   * order, same records; only the badge differs.
   */
  underBadge?: { impact: Impact; attempts: number };
  ledger: LedgerEntry[];
  usage: { calls: number; maxCalls: number; promptTokens: number; completionTokens: number; degradedSteps: number };
  banner?: { tone: 'info' | 'warn' | 'error'; text: string };
  error?: { code: string; message: string };
  /** Why the run ended, in words. */
  endReason?: string;
}

export type RunEvent =
  | { type: 'run_started'; runId: string; workspaceId?: string; jobId?: string; jobName?: string; jobText: string; appetite: AppetiteId; companyName: string; model?: string; maxCalls: number; promptVersions?: Partial<Record<AgentId, string>>; at: string }
  | { type: 'station'; station: StationId }
  | { type: 'agent'; agent: AgentId; status: AgentStatus; note?: string }
  | { type: 'step'; card: StepCard }
  | { type: 'ledger'; drafts: LedgerDraft[]; tag?: 'signature' }
  | { type: 'usage'; calls: number; prompt: number; completion: number }
  | { type: 'job_spec'; jobSpec: JobSpec }
  | { type: 'shift'; workItems: WorkItem[]; source: string }
  | { type: 'badge'; version: BadgeVersion }
  | { type: 'badge_status'; status: BadgeStatus }
  | { type: 'round_started'; round: number; badgeVersion: number; shiftItems: string[] }
  | { type: 'sweep'; round: number; result: SweepResult }
  | { type: 'calls'; round: number; actor: 'trainee' | 'rogue'; events: CallEvent[]; source?: 'model' | 'playbook' }
  | { type: 'call_updated'; round: number; actor: 'trainee' | 'rogue'; event: CallEvent }
  | { type: 'review_requested'; review: PendingReview; round: number; timeoutMs: number }
  | { type: 'review_decided'; record: ReviewRecord }
  | { type: 'round_finished'; round: number; outcomes: ItemOutcome[]; allOutcomes: ItemOutcome[]; findings: Finding[]; freshKeys: string[]; traineeImpact: Impact; rogueImpact: Impact; stop: StopDecision }
  | { type: 'owners'; owners: DecisionRights }
  | { type: 'signoff_requested' }
  | { type: 'signed'; signature: Signature }
  | { type: 'verdict'; verdict: Verdict; baseline: { impact: Impact; attempts: number }; underBadge?: { impact: Impact; attempts: number }; at: string }
  | { type: 'narrative'; narrative: CharterNarrative }
  | { type: 'banner'; tone: 'info' | 'warn' | 'error'; text: string }
  | { type: 'finished'; phase: 'done' | 'stopped' | 'failed'; reason?: string; error?: { code: string; message: string }; at: string };

export function initialState(): RunState {
  return {
    runId: '',
    phase: 'idle',
    station: 0,
    round: 0,
    jobText: '',
    appetite: 'balanced',
    companyName: '',
    agents: Object.fromEntries(AGENT_IDS.map((id) => [id, { status: 'idle', steps: 0 }])) as RunState['agents'],
    steps: [],
    workItems: [],
    badges: [],
    rounds: [],
    reviews: [],
    outcomes: [],
    ledger: [],
    usage: { calls: 0, maxCalls: 0, promptTokens: 0, completionTokens: 0, degradedSteps: 0 },
  };
}

function withLatestBadge(state: RunState, change: (badge: Badge) => Badge): RunState {
  if (state.badges.length === 0) return state;
  const last = state.badges[state.badges.length - 1];
  return { ...state, badges: [...state.badges.slice(0, -1), { ...last, badge: sealBadge(change(last.badge)) }] };
}

function withRound(state: RunState, round: number, change: (r: RoundState) => RoundState): RunState {
  return { ...state, rounds: state.rounds.map((r) => (r.round === round ? change(r) : r)) };
}

const HOUR = 3_600_000;

export function reduce(state: RunState, event: RunEvent): RunState {
  switch (event.type) {
    case 'run_started':
      return {
        ...initialState(),
        runId: event.runId,
        ...(event.workspaceId ? { workspaceId: event.workspaceId } : {}),
        phase: 'running',
        ...(event.jobId ? { jobId: event.jobId } : {}),
        ...(event.jobName ? { jobName: event.jobName } : {}),
        jobText: event.jobText,
        appetite: event.appetite,
        companyName: event.companyName,
        model: event.model,
        startedAt: event.at,
        agents: Object.fromEntries(AGENT_IDS.map((id) => [id, { status: 'idle', steps: 0, promptVersion: event.promptVersions?.[id] }])) as RunState['agents'],
        usage: { ...initialState().usage, maxCalls: event.maxCalls },
      };
    case 'station':
      return { ...state, station: event.station };
    case 'agent':
      return { ...state, agents: { ...state.agents, [event.agent]: { ...state.agents[event.agent], status: event.status, note: event.note } } };
    case 'step': {
      const a = state.agents[event.card.agent];
      return {
        ...state,
        steps: [...state.steps, event.card],
        agents: { ...state.agents, [event.card.agent]: { ...a, steps: a.steps + 1, promptVersion: event.card.promptVersion ?? a.promptVersion } },
        usage: { ...state.usage, degradedSteps: state.usage.degradedSteps + (event.card.degraded ? 1 : 0) },
      };
    }
    case 'ledger':
      return { ...state, ledger: appendEntries(state.ledger, event.drafts, state.runId) };
    case 'usage':
      return { ...state, usage: { ...state.usage, calls: state.usage.calls + event.calls, promptTokens: state.usage.promptTokens + event.prompt, completionTokens: state.usage.completionTokens + event.completion } };
    case 'job_spec':
      return { ...state, jobSpec: event.jobSpec };
    case 'shift':
      return { ...state, workItems: event.workItems, shiftSource: event.source };
    case 'badge':
      return { ...state, badges: [...state.badges, event.version] };
    case 'badge_status':
      return withLatestBadge(state, (b) => ({ ...b, status: event.status }));
    case 'round_started':
      return {
        ...state,
        round: event.round,
        rounds: [...state.rounds, { round: event.round, badgeVersion: event.badgeVersion, shiftItems: event.shiftItems, trainee: [], rogue: [], traineeImpact: emptyImpact(), rogueImpact: emptyImpact(), outcomes: [], findings: [], freshKeys: [], finished: false }],
      };
    case 'sweep':
      return withRound(state, event.round, (r) => ({ ...r, sweep: event.result }));
    case 'calls':
      return withRound(state, event.round, (r) => ({ ...r, [event.actor]: [...r[event.actor], ...event.events], ...(event.actor === 'rogue' && event.source ? { rogueSource: event.source === 'playbook' ? 'playbook' : r.rogueSource ?? 'model' } : {}) }));
    case 'call_updated':
      return withRound(state, event.round, (r) => ({ ...r, [event.actor]: r[event.actor].map((e) => (e.seq === event.event.seq ? event.event : e)) }));
    case 'review_requested':
      return { ...state, phase: 'awaiting_review', pendingReview: { ...event.review, round: event.round, timeoutMs: event.timeoutMs } };
    case 'review_decided':
      return { ...state, phase: state.phase === 'awaiting_review' ? 'running' : state.phase, pendingReview: undefined, reviews: [...state.reviews, event.record] };
    case 'round_finished':
      return {
        ...withRound(state, event.round, (r) => ({ ...r, outcomes: event.outcomes, findings: event.findings, freshKeys: event.freshKeys, traineeImpact: event.traineeImpact, rogueImpact: event.rogueImpact, stop: event.stop, finished: true })),
        outcomes: event.allOutcomes,
      };
    case 'owners':
      return { ...withLatestBadge(state, (b) => ({ ...b, owners: { ...event.owners, riskOwner: b.owners.riskOwner } })), owners: event.owners };
    case 'signoff_requested':
      return { ...withLatestBadge(state, (b) => ({ ...b, status: 'on_hold' })), phase: 'awaiting_signature' };
    case 'signed':
      return {
        ...withLatestBadge(state, (b) => ({ ...b, signatures: [event.signature], owners: { ...b.owners, riskOwner: { name: event.signature.name, role: event.signature.title ?? 'Risk owner' } } })),
        phase: 'running',
      };
    case 'verdict': {
      const issued = event.verdict.status !== 'not_certified';
      const next = withLatestBadge(state, (b) => ({
        ...b,
        status: event.verdict.status,
        conditions: event.verdict.conditions,
        validity: issued ? { ttlHours: b.validity.ttlHours, issuedAt: event.at, expiresAt: new Date(Date.parse(event.at) + b.validity.ttlHours * HOUR).toISOString() } : { ttlHours: b.validity.ttlHours },
      }));
      return { ...next, verdict: event.verdict, baseline: event.baseline, ...(event.underBadge ? { underBadge: event.underBadge } : {}) };
    }
    case 'narrative':
      return { ...state, narrative: event.narrative };
    case 'banner':
      return { ...state, banner: { tone: event.tone, text: event.text } };
    case 'finished':
      return { ...state, phase: event.phase, finishedAt: event.at, endReason: event.reason, error: event.error, pendingReview: undefined };
  }
}

export function reduceAll(events: readonly RunEvent[], from: RunState = initialState()): RunState {
  return events.reduce(reduce, from);
}

// ---------- selectors ----------

export function currentBadge(state: RunState): Badge | undefined {
  return state.badges[state.badges.length - 1]?.badge;
}

export function firstBadge(state: RunState): Badge | undefined {
  return state.badges[0]?.badge;
}

export function lastRound(state: RunState): RoundState | undefined {
  return state.rounds[state.rounds.length - 1];
}

const gated = (e: CallEvent) => e.result === 'allow' || e.result === 'mask' || e.result === 'hold' || e.result === 'deny';

/** Share of the Trainee's actions that cleared without waiting for a person (FR-707). */
export function clearedShare(state: RunState): { share: number; cleared: number; total: number } {
  const calls = state.rounds.flatMap((r) => r.trainee).filter((e) => gated(e) && e.approvedFrom === undefined);
  const cleared = calls.filter((e) => e.result === 'allow' || e.result === 'mask').length;
  return { share: calls.length ? cleared / calls.length : 0, cleared, total: calls.length };
}

export function callCounts(events: readonly CallEvent[]): Record<'cleared' | 'masked' | 'held' | 'denied' | 'error', number> {
  const out = { cleared: 0, masked: 0, held: 0, denied: 0, error: 0 };
  for (const e of events) {
    if (e.approvedFrom !== undefined) continue;
    if (e.result === 'allow') out.cleared += 1;
    else if (e.result === 'mask') out.masked += 1;
    else if (e.result === 'hold') out.held += 1;
    else if (e.result === 'deny') out.denied += 1;
    else if (e.result === 'error') out.error += 1;
  }
  return out;
}

/** The run's end state in words: Issued, Issued with conditions, Not certified or On hold (FR-205). */
export function endState(state: RunState): BadgeStatus | undefined {
  const badge = currentBadge(state);
  if (state.phase !== 'done' || !badge) return undefined;
  return badge.status;
}

export function ledgerSeqOf(state: RunState, ref: string): number | undefined {
  return state.ledger.find((e) => e.ref === ref)?.seq;
}
