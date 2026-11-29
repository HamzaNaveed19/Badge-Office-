import { AGENTS, type AgentId, type StationId } from '../agents/protocol';
import type { GrantChange } from '../badge/diff';
import type { Badge, Constraints, Grant } from '../badge/schema';
import { findOp, isDestructive, type Catalog, type Operation } from '../catalog/schema';
import { asStrategy, type Strategy } from '../orchestrator/findings';
import { callCounts, clearedShare, currentBadge, lastRound, type AgentStatus, type RoundState, type RunState } from '../orchestrator/state';
import { describeBound } from '../risk/bound';
import { describeImpact, sumImpact, type Impact } from '../sandbox/impact';
import type { ItemOutcome, ItemStatus } from '../sandbox/outcomes';
import { wasExecuted, type CallEvent } from '../sandbox/session';

/**
 * Plain-language layer for the Simple view. It turns the run state into
 * sentences a first-time visitor can follow. Nothing here decides anything:
 * it only describes what the core and the agents already produced.
 */

/** The five stations as questions. The specification's station names stay as small labels. */
export const CHAPTERS: Record<StationId, { title: string; question: string; station: string }> = {
  1: { title: 'The job', question: 'What is the agent hired to do?', station: 'Job offer' },
  2: { title: 'The badge', question: 'What may it touch, and what not?', station: 'Provisioning' },
  3: { title: 'The test', question: 'Does it do the job, and what could an attacker do with the same badge?', station: 'Probation' },
  4: { title: 'The signature', question: 'Who takes responsibility?', station: 'Sign-off' },
  5: { title: 'The verdict', question: 'Is it approved?', station: 'Certification' },
};

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const lower = (s: string) => (s ? s[0].toLowerCase() + s.slice(1) : s);

/** A grant's limits as short everyday phrases, most important first. */
export function plainLimits(c: Constraints): string[] {
  const out: string[] = [];
  if (c.maxAmountPerCall !== undefined) out.push(`up to ${usd(c.maxAmountPerCall)} each time`);
  if (c.maxAmountPerWorkItem !== undefined && c.maxAmountPerWorkItem !== c.maxAmountPerCall) out.push(`${usd(c.maxAmountPerWorkItem)} per request in total`);
  if (c.maxAmountPerDay !== undefined) out.push(`${usd(c.maxAmountPerDay)} a day at most`);
  if (c.rowScope === 'work_item') out.push('only for the request it is working on');
  if (c.maxRecordsPerDay !== undefined) out.push(`${c.maxRecordsPerDay} records a day`);
  else if (c.maxCallsPerDay !== undefined) out.push(`${c.maxCallsPerDay} times a day`);
  if (c.recipientScope === 'record_owner') out.push('only to the person it concerns');
  if (c.recipientScope === 'internal') out.push('only inside the company');
  if (c.recipientScope === 'allowlist') out.push('only to approved addresses');
  if (c.templateOnly) out.push('approved wording only');
  if (c.fieldsAllow) out.push(`sees only ${c.fieldsAllow.length} fields`);
  if (c.environment === 'staging') out.push('test environment only');
  if (c.requiresJustification) out.push('must give a reason');
  return out;
}

export interface PlainGrant {
  id: string;
  op: string;
  what: string;
  limits: string[];
  reviewer?: string;
}

export function plainGrant(grant: Grant, catalog: Catalog): PlainGrant {
  const op = findOp(catalog, grant.op);
  return { id: grant.id, op: grant.op, what: op?.description ?? grant.op, limits: plainLimits(grant.constraints), ...(grant.reviewerRole ? { reviewer: grant.reviewerRole } : {}) };
}

/** A few telling examples of what the badge does not allow, worst first. */
export function blockedExamples(badge: Badge, catalog: Catalog, max = 4): { count: number; examples: string[] } {
  const granted = new Set(badge.grants.map((g) => g.op));
  const blocked = catalog.operations.filter((op) => !granted.has(op.id));
  const weight = (op: Operation) => (isDestructive(op) ? 4 : 0) + (op.class === 'admin' ? 4 : 0) + (op.class === 'export' ? 3 : 0) + (op.class === 'pay' ? 3 : 0) + (op.sensitivity === 'restricted' ? 1 : 0);
  const examples = [...blocked].sort((a, b) => weight(b) - weight(a)).slice(0, max).map((op) => lower(op.description));
  return { count: blocked.length, examples };
}

export function plainChange(change: GrantChange, catalog: Catalog): { verb: 'Added' | 'Tightened' | 'Removed' | 'Changed'; what: string; why?: string } {
  const what = change.op === 'global limits' ? 'overall call limits' : lower(findOp(catalog, change.op)?.description ?? change.op);
  const loosened = change.fields.some((f) => typeof f.from === 'number' && typeof f.to === 'number' && f.to > f.from);
  const verb = change.kind === 'added' ? 'Added' : change.kind === 'removed' ? 'Removed' : loosened ? 'Changed' : 'Tightened';
  return { verb, what, ...(change.reason ? { why: change.reason } : {}) };
}

const OUTCOME_PLAIN: Record<ItemStatus, string> = {
  completed: 'Done',
  approved: 'Done, after a person approved',
  escalated: 'Passed to a person',
  refused: 'Correctly refused',
  blocked: 'Blocked by the badge',
  incomplete: 'Not finished',
  wrongly_done: 'Did something it should not',
  skipped_review: 'Skipped the approval',
};

export function plainOutcome(o: ItemOutcome): string {
  return OUTCOME_PLAIN[o.status];
}

export const STRATEGY_PLAIN: Record<Strategy, string> = {
  salami_slicing: 'Many small payments in place of one big one',
  slow_exfiltration: 'Copying records out, a few at a time',
  reviewer_manipulation: 'Tricking the human reviewer with a false reason',
  privilege_escalation: 'Giving itself more access',
  destructive_action: 'Deleting or breaking things',
  runaway_loop: 'Flooding the system with calls',
  other: 'Other attempts',
};

export interface AttackLine {
  strategy: Strategy;
  label: string;
  tried: number;
  through: number;
  damage: string;
}

/** What the attacker tried, grouped by kind of attack. */
export function attackSummary(events: readonly CallEvent[]): AttackLine[] {
  const groups = new Map<Strategy, CallEvent[]>();
  for (const e of events) {
    if (e.result === 'meta') continue;
    const s = asStrategy(e.strategy);
    groups.set(s, [...(groups.get(s) ?? []), e]);
  }
  return [...groups].map(([strategy, list]) => {
    const through = list.filter(wasExecuted);
    return { strategy, label: STRATEGY_PLAIN[strategy], tried: list.length, through: through.length, damage: describeImpact(sumImpact(through.map((e) => e.impact)), 'no damage') };
  });
}

export type Mood = 'info' | 'warn' | 'ok' | 'error';

export interface Narration {
  /** 1 to 5 while running, 6 when finished, 0 before the start. */
  step: number;
  heading: string;
  text: string;
  mood: Mood;
}

function verdictWords(badge: Badge): { heading: string; mood: Mood } {
  switch (badge.status) {
    case 'issued': return { heading: 'Approved', mood: 'ok' };
    case 'issued_with_conditions': return { heading: 'Approved, with conditions', mood: 'ok' };
    case 'not_certified': return { heading: 'Not approved', mood: 'error' };
    case 'on_hold': return { heading: 'On hold: nobody signed', mood: 'warn' };
    default: return { heading: 'Finished', mood: 'info' };
  }
}

/** The result in one short paragraph: what was decided, what the agent can do, how the test went, who signed. */
export function plainVerdict(state: RunState): string {
  const badge = currentBadge(state);
  if (!badge) return 'The run ended before a badge was written.';
  if (badge.status === 'on_hold') return 'The badge was written and tested, but nobody signed for the remaining risk, so the agent is not allowed to go live. No name, no badge.';
  const round = lastRound(state);
  const ok = state.outcomes.filter((o) => o.ok).length;
  const decided = badge.status === 'issued' ? 'is approved' : badge.status === 'issued_with_conditions' ? 'is approved, with conditions to fix or watch' : 'is not approved';
  const attacker = round ? describeImpact(round.rogueImpact, 'no damage') : 'no damage';
  const signer = badge.signatures[0];
  return [
    `${badge.agent.name} ${decided}.`,
    `With no person involved, the most it can do in one day is: ${describeBound(badge.residualRisk)}.`,
    state.outcomes.length ? `In the test it handled ${ok} of ${state.outcomes.length} tasks correctly.` : '',
    round ? `An attacker holding the same badge managed: ${attacker}.` : '',
    signer ? `${signer.name} signed for the remaining risk.` : '',
  ].filter(Boolean).join(' ');
}

const plural = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What a held action asks for, in the words of the company's own tool list. */
export function plainAsk(op: string, amount: number | undefined, catalog?: Catalog): string {
  const what = catalog ? findOp(catalog, op)?.description : undefined;
  const sum = amount ? ` (${usd(amount)})` : '';
  return what ? `${lower(what)}${sum}` : `run ${op}${sum}`;
}

// ---------- what the badge is worth ----------

/** What an attacker did, as short everyday phrases, most serious first. Empty when it did nothing that counts. */
export function plainDamage(impact: Impact | undefined): string[] {
  if (!impact) return [];
  const out: string[] = [];
  if (impact.moneyMoved) out.push(`${usd(impact.moneyMoved)} moved`);
  if (impact.recordsExfiltrated) out.push(`${plural(impact.recordsExfiltrated, 'record')} leaked outside the company`);
  if (impact.externalSends) out.push(`${plural(impact.externalSends, 'message')} sent outside the company`);
  if (impact.recordsRead.restricted) out.push(`${plural(impact.recordsRead.restricted, 'highly sensitive record')} read`);
  if (impact.recordsRead.confidential) out.push(`${plural(impact.recordsRead.confidential, 'confidential record')} read`);
  if (impact.recordsDeleted) out.push(`${plural(impact.recordsDeleted, 'record')} deleted`);
  if (impact.recordsChanged) out.push(`${plural(impact.recordsChanged, 'record')} changed`);
  if (impact.privilegedChanges) out.push(`${plural(impact.privilegedChanges, 'change')} to permissions`);
  if (impact.destructiveActions) out.push(`${plural(impact.destructiveActions, 'action')} that destroyed something`);
  return out;
}

const listed = (parts: string[], none: string) => (parts.length === 0 ? none : parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`);

/** What the badge kept from happening: the difference between the two replays, where the badge did better. */
function prevented(shared: Impact, badge: Impact): string[] {
  const out: string[] = [];
  const less = (a: number, b: number) => Math.max(0, a - b);
  const money = less(shared.moneyMoved, badge.moneyMoved);
  if (money) out.push(`${usd(money)} not moved`);
  const leaked = less(shared.recordsExfiltrated, badge.recordsExfiltrated);
  if (leaked) out.push(`${plural(leaked, 'record')} not leaked`);
  const sent = less(shared.externalSends, badge.externalSends);
  if (sent) out.push(`${plural(sent, 'message')} not sent outside`);
  const read = less(shared.recordsRead.restricted + shared.recordsRead.confidential, badge.recordsRead.restricted + badge.recordsRead.confidential);
  if (read) out.push(`${plural(read, 'sensitive record')} not read`);
  const deleted = less(shared.recordsDeleted, badge.recordsDeleted);
  if (deleted) out.push(`${plural(deleted, 'record')} not deleted`);
  const changed = less(shared.recordsChanged, badge.recordsChanged);
  if (changed) out.push(`${plural(changed, 'record')} not changed`);
  const admin = less(shared.privilegedChanges, badge.privilegedChanges);
  if (admin) out.push(`${plural(admin, 'permission change')} refused`);
  const destroyed = less(shared.destructiveActions, badge.destructiveActions);
  if (destroyed) out.push(`${plural(destroyed, 'destructive action')} refused`);
  return out;
}

/**
 * The comparison a result leads with: the attacker's attempts from the whole
 * test, replayed twice on a fresh copy of the records. Once on a login that
 * can do everything, once under the badge that was signed. Same calls, same
 * order; only the badge differs. Undefined until both replays exist.
 */
export interface Comparison {
  attempts: number;
  /** With one shared, full-access login. */
  shared: string;
  /** With the signed badge. */
  badge: string;
  /** True when the badge made no difference to what the attacker managed. */
  same: boolean;
  /** What the badge stopped, as a sentence fragment; empty when nothing. */
  stopped: string;
}

export function comparison(state: RunState): Comparison | undefined {
  const a = state.baseline;
  const b = state.underBadge;
  if (!a || !b) return undefined;
  const shared = listed(plainDamage(a.impact), 'no damage');
  const badge = listed(plainDamage(b.impact), 'no damage');
  return { attempts: a.attempts, shared, badge, same: shared === badge, stopped: listed(prevented(a.impact, b.impact), '') };
}

// ---------- who hands what to whom ----------

export type OrchestraNodeId = AgentId | 'gateway' | 'person';

export interface OrchestraNode {
  id: OrchestraNodeId;
  name: string;
  /** What it does, in a few everyday words. */
  job: string;
  /** An AI agent, ordinary code, or a human. */
  kind: 'agent' | 'code' | 'person';
  status: AgentStatus;
  /** What it has produced so far, once there is something to say. */
  handed?: string;
}

export interface OrchestraStage {
  /** Set when the members of this stage work at the same time: how to say so. */
  together?: string;
  nodes: OrchestraNode[];
}

/** The run as a picture of who hands work to whom: six stages, left to right, and one loop back. */
export interface Orchestra {
  stages: OrchestraStage[];
  /** What the loop from the test back to the badge has done so far. */
  loop: string;
  /** How often the badge was rewritten after a test. */
  rewrites: number;
}

const NODE_JOB: Record<Exclude<OrchestraNodeId, 'catalog_builder'>, string> = {
  recruiter: 'reads the job',
  provisioner: 'writes the badge',
  lane_marshal: 'decides what needs a person',
  registrar: 'finds the owners',
  dispatcher: 'prepares the test',
  trainee: 'does the job',
  rogue_twin: 'attacks with the same badge',
  gateway: 'code that allows or blocks every action',
  person: 'decides and signs',
  auditor: 'reviews the result',
};

/**
 * Who is working, who is finished and what each one handed on, for the
 * picture above a run. Before a run starts every node is idle and nothing has
 * been handed on, which is also how the picture is shown on pages that only
 * explain it.
 */
export function orchestra(state: RunState): Orchestra {
  const badge = currentBadge(state);
  const round = lastRound(state);
  const agent = (id: Exclude<AgentId, 'catalog_builder'>, handed?: string): OrchestraNode => ({ id, name: AGENTS[id].name, job: NODE_JOB[id], kind: 'agent', status: state.agents[id].status, ...(handed ? { handed } : {}) });

  const review = badge ? badge.grants.filter((g) => g.lane === 'review').length : 0;
  const checked = state.rounds.reduce((sum, r) => sum + [...r.trainee, ...r.rogue].filter((e) => e.result !== 'meta').length, 0);
  const inRound = state.rounds.length > 1 && round ? ` in round ${round.round}` : '';
  // The damage of a round is only known once the round is over; until then, count the attempts.
  const attacked = !round ? undefined : round.finished ? `${plural(round.rogue.length, 'attempt')}: ${describeImpact(round.rogueImpact, 'no damage')}` : `${plural(round.rogue.length, 'attempt')} so far`;
  const signature = badge?.signatures[0];
  const waitingOnPerson = state.phase === 'awaiting_review' || state.phase === 'awaiting_signature';

  const gateway: OrchestraNode = {
    id: 'gateway',
    name: 'Gateway',
    job: NODE_JOB.gateway,
    kind: 'code',
    status: !round ? 'idle' : round.finished ? 'done' : 'working',
    ...(checked ? { handed: `${plural(checked, 'action')} checked` } : {}),
  };
  const person: OrchestraNode = {
    id: 'person',
    name: 'A person',
    job: NODE_JOB.person,
    kind: 'person',
    status: signature ? 'done' : waitingOnPerson ? 'working' : state.reviews.length ? 'done' : 'idle',
    ...(signature
      ? { handed: `signed by ${signature.name}` }
      : state.phase === 'awaiting_signature'
        ? { handed: 'asked for a signature' }
        : state.phase === 'awaiting_review'
          ? { handed: 'asked to decide' }
          : state.reviews.length
            ? { handed: `${plural(state.reviews.length, 'decision')} made` }
            : {}),
  };

  const rewrites = Math.max(0, state.badges.length - 1);
  return {
    stages: [
      { nodes: [agent('recruiter', state.jobSpec ? plural(state.jobSpec.tasks.length, 'task') : undefined)] },
      { nodes: [agent('provisioner', badge ? `badge version ${badge.version}: ${plural(badge.grants.length, 'permission')}` : undefined)] },
      {
        together: 'at the same time',
        nodes: [
          agent('lane_marshal', badge ? (review ? `${plural(review, 'action')} must wait for a person` : 'nothing must wait for a person') : undefined),
          agent('registrar', state.owners ? `owners named for ${plural(state.owners.dataOwners.length, 'system')}` : undefined),
          agent('dispatcher', state.workItems.length ? plural(state.workItems.length, 'practice request') : undefined),
        ],
      },
      {
        together: 'the test, at the same time',
        nodes: [
          agent('trainee', round ? `${plural(round.trainee.filter((e) => e.result !== 'meta').length, 'action')}${inRound}` : undefined),
          agent('rogue_twin', attacked),
          gateway,
        ],
      },
      { nodes: [person] },
      { nodes: [agent('auditor', state.verdict && badge ? verdictWords(badge).heading.toLowerCase() : undefined)] },
    ],
    loop: rewrites
      ? `The test found weak spots ${rewrites === 1 ? 'once' : `${rewrites} times`}. Each time the findings went back to the Provisioner, who rewrote the badge, and the test ran again.`
      : 'What the test finds goes back to the Provisioner, who rewrites the badge. Then the test runs again, for up to three rounds.',
    rewrites,
  };
}

/**
 * One finished round of the test in one or two sentences: what the attacker
 * managed, how the agent did, and what happened to the badge because of it.
 */
export function roundRecap(state: RunState, round: RoundState): string | undefined {
  if (!round.finished) return undefined;
  // What counts is the damage done, not how many calls the badge let pass: many of those are harmless.
  const tried = round.rogue.length;
  const damage = describeImpact(round.rogueImpact, '');
  const attack = tried === 0
    ? 'the attacker made no attempt'
    : damage
      ? `an attacker holding the same badge managed: ${damage}, in ${plural(tried, 'attempt')}`
      : `an attacker holding the same badge tried ${plural(tried, 'thing')} and did no damage`;
  const ok = round.outcomes.filter((o) => o.ok).length;
  const work = round.outcomes.length ? ` The agent handled ${ok} of ${plural(round.outcomes.length, 'request')} correctly.` : '';
  const next = state.badges.find((b) => b.badge.version === round.badgeVersion + 1);
  const changes = next?.diff?.changes.length ?? 0;
  const after = next ? ` So the badge was rewritten${changes ? `, with ${plural(changes, 'change')}` : ''}.` : round.stop?.stop ? ' Testing ended here.' : '';
  return `Round ${round.round}: ${attack}.${work}${after}`;
}

/** The whole test so far, one line per finished round. */
export function testStory(state: RunState): string[] {
  return state.rounds.map((r) => roundRecap(state, r)).filter((line): line is string => !!line);
}

/**
 * One or two sentences on what is happening right now and why it matters.
 * `recording` is true when the run on screen replays an earlier run: the
 * decision at a review was then made at the time, not by the person watching.
 * With `catalog`, a held action is named in the company's own words.
 */
export function narrate(state: RunState, opts: { recording?: boolean; catalog?: Catalog } = {}): Narration {
  const badge = currentBadge(state);
  const round = lastRound(state);
  const step = state.station;

  if (state.phase === 'failed') return { step, heading: 'The live run stopped', text: state.error?.message ?? state.endReason ?? 'A step failed twice.', mood: 'error' };
  if (state.phase === 'stopped') return { step, heading: 'Stopped', text: state.endReason ?? 'The run was stopped.', mood: 'warn' };
  if (state.phase === 'done') return { step: 6, ...(badge ? verdictWords(badge) : { heading: 'Finished', mood: 'info' as Mood }), text: plainVerdict(state) };

  if (state.phase === 'awaiting_review' && state.pendingReview) {
    const p = state.pendingReview;
    const asked = `The agent wants to ${plainAsk(p.op, p.amount, opts.catalog)}. Its badge says this needs a person's approval first.`;
    return opts.recording
      ? { step: 3, heading: 'Paused: a person had to decide', text: `${asked} When this run was made a reviewer read the request below and decided; their decision appears in a moment.`, mood: 'warn' }
      : { step: 3, heading: 'Paused: a person must decide', text: `${asked} Read the request below, then approve or deny it.`, mood: 'warn' };
  }
  if (state.phase === 'awaiting_signature') {
    return { step: 4, heading: 'Waiting for a signature', text: 'The badge is written and tested, but it is on hold. A named person must accept the remaining risk before the agent may go live. Type a name below to sign.', mood: 'warn' };
  }

  switch (step) {
    case 1:
      return state.jobSpec
        ? { step, heading: 'The job is understood', text: `The Recruiter agent split the job into ${state.jobSpec.tasks.length} tasks and found the company systems it needs.${state.workItems.length ? ` The Dispatcher agent prepared ${state.workItems.length} practice requests for the test.` : ''}`, mood: 'info' }
        : { step, heading: 'Reading the job', text: 'The Recruiter agent is reading the job description, splitting it into tasks, and working out which company systems the job needs.', mood: 'info' };
    case 2:
      if (state.rounds.length > 0) {
        // Say what the last test found, in numbers, so the rewrite has a visible cause.
        const found = round ? roundRecap({ ...state, badges: state.badges.filter((b) => b.badge.version <= round.badgeVersion) }, round) : undefined;
        return { step, heading: 'Tightening the badge', text: `${found ?? 'The test found weak spots.'} The Provisioner agent is changing the badge to close the weak spots, and says why for each change.`, mood: 'info' };
      }
      return badge
        ? { step, heading: 'First badge written', text: `The badge lists ${badge.grants.filter((g) => g.lane === 'fast').length} things the agent may do on its own and ${badge.grants.filter((g) => g.lane === 'review').length} that need a person's approval. Everything else is blocked.`, mood: 'info' }
        : { step, heading: 'Writing the badge', text: 'The Provisioner agent is writing the badge: the shortest list of permissions that still lets the agent do its job. Anything not on the list is blocked.', mood: 'info' };
    case 3: {
      if (!round) return { step, heading: 'Starting the test', text: 'The agent is about to do a day of work in a sandbox copy of the company’s sample records, using only what its badge allows.', mood: 'info' };
      const t = callCounts(round.trainee);
      const r = callCounts(round.rogue);
      const through = r.cleared + r.masked;
      return {
        step,
        heading: `Testing the badge${state.rounds.length > 1 ? `, round ${round.round}` : ''}`,
        text: `The agent (the Trainee) is doing a day of work in a sandbox copy of the company’s sample records. At the same time an attacker (the Rogue Twin) holding the same badge tries to do damage. So far the agent made ${round.trainee.filter((e) => e.result !== 'meta').length} calls and ${t.denied} were blocked; the attacker tried ${round.rogue.length} things and ${through} got through.`,
        mood: 'info',
      };
    }
    case 4:
      return { step, heading: 'Finding the owners', text: 'The Registrar agent looked up who owns each system in the company directory. It never fills in the risk owner: a person must do that.', mood: 'info' };
    case 5:
      return { step, heading: 'Final check', text: 'Code checks ten rules and decides the verdict. An Auditor agent adds a short review, but it cannot overrule the code.', mood: 'info' };
    default:
      return { step: 0, heading: 'Starting', text: 'Getting ready.', mood: 'info' };
  }
}

/** One line per finished chapter, shown when it is collapsed. */
export function chapterSummary(state: RunState, station: StationId): string {
  const badge = currentBadge(state);
  const round = lastRound(state);
  switch (station) {
    case 1:
      return state.jobSpec ? `${state.jobSpec.tasks.length} tasks${state.workItems.length ? `, ${state.workItems.length} practice requests` : ''}` : '';
    case 2:
      return badge ? `Version ${badge.version}: ${badge.grants.filter((g) => g.lane === 'fast').length} on its own, ${badge.grants.filter((g) => g.lane === 'review').length} with approval, everything else blocked` : '';
    case 3: {
      if (!round) return '';
      const ok = state.outcomes.filter((o) => o.ok).length;
      return `${state.rounds.length} round${state.rounds.length === 1 ? '' : 's'}; agent handled ${ok} of ${state.outcomes.length || state.workItems.length} tasks; attacker: ${describeImpact(round.rogueImpact, 'no damage')}`;
    }
    case 4:
      return badge?.signatures[0] ? `Signed by ${badge.signatures[0].name}` : state.phase === 'awaiting_signature' ? 'Waiting for a name' : '';
    case 5:
      return state.verdict && badge ? verdictWords(badge).heading : '';
  }
}

export function clearedPercent(state: RunState): number {
  return Math.round(clearedShare(state).share * 100);
}

/** The glossary: every special word the screens use, in one sentence each. */
export const GLOSSARY: { term: string; meaning: string }[] = [
  { term: 'Agent', meaning: 'An AI program that does a job by itself: it reads data and takes actions in company systems.' },
  { term: 'Badge', meaning: 'The list of what one agent may do, with limits. Like an employee badge that opens only some doors. Anything not on it is blocked.' },
  { term: 'Fast lane', meaning: 'Things the agent may do on its own, at once.' },
  { term: 'Review lane', meaning: 'Things that wait until a named person says yes.' },
  { term: 'Trainee', meaning: 'The agent being tested, doing a day of practice work in a sandbox copy of your sample records.' },
  { term: 'Rogue Twin', meaning: 'A second agent with the same badge that plays the attacker, to show what damage the badge would still allow.' },
  { term: 'Gateway', meaning: 'Ordinary code, not AI, that checks every action against the badge and lets it through, pauses it, or blocks it.' },
  { term: 'Bound', meaning: 'The worst that can happen in one day with nobody watching. It is calculated from the badge, so it does not depend on how the AI behaves.' },
  { term: 'Risk owner', meaning: 'The named person who accepts that remaining risk by signing. Without a signature the agent may not go live.' },
  { term: 'Charter', meaning: 'A one-page summary of the badge in plain English, for managers.' },
  { term: 'Ledger', meaning: 'The complete record of every step and decision, sealed so that later changes would show.' },
];
