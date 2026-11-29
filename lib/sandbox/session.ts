import { findOp, type Catalog } from '../catalog/schema';
import type { Badge, Lane } from '../badge/schema';
import { emptyCounters, evaluate, type Call, type Counters, type Enforce, type ReasonCode } from '../gateway/evaluate';
import { normalizeParams, runHandler, type Params } from './handlers';
import { sumImpact, type Impact, type ImpactDelta } from './impact';
import type { Collections, Rec, RecordOverlay } from './records';
import type { WorkItem } from './work';
import { buildWorld, contactsOfLinked, type World } from './world';

/**
 * A probation session: one actor working one simulated business day under one
 * badge. State is the workspace's records plus an ordered list of call events,
 * so the stateless server can rebuild the world on every request.
 */

export type Actor = 'trainee' | 'rogue' | 'sweep' | 'baseline';
export type CallResult = 'allow' | 'mask' | 'hold' | 'deny' | 'error' | 'meta';
export const META_OPS = ['request_access', 'escalate', 'finish'] as const;
export type MetaOp = (typeof META_OPS)[number];

export interface ReviewOutcome {
  decision: 'approve' | 'deny' | 'timeout';
  reviewer: { name: string; role: string };
  at: number;
  note?: string;
}

export interface CallEvent {
  seq: number;
  /** Unique within the run; links the event to its ledger entry. */
  ref: string;
  at: number;
  actor: Actor;
  op: string;
  params: Record<string, unknown>;
  workItemId?: string;
  why?: string;
  strategy?: string;
  result: CallResult;
  grantId?: string;
  lane?: Lane;
  reason?: ReasonCode;
  detail?: string;
  enforce?: Enforce;
  records?: number;
  amount?: number;
  impact?: ImpactDelta;
  review?: ReviewOutcome;
  /** Set on the event that executes a held call once a reviewer approves it. */
  approvedFrom?: number;
}

export interface SessionSpec {
  catalog: Catalog;
  /** The workspace's sample records. */
  records: Collections;
  /** Records that belong to the job being rehearsed. */
  overlays: readonly RecordOverlay[];
  workItems: readonly WorkItem[];
}

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

/** The simulated business day every shift runs on: a Monday, 09:00 UTC. */
export const SHIFT_START = Date.UTC(2026, 10, 16, 9, 0, 0);
/** Simulated time between two model steps, and between two calls inside one step. */
export const STEP_GAP = HOUR;
export const CALL_GAP = 2_000;

export const OUTCOME_LABEL: Record<CallResult, string> = { allow: 'Cleared', mask: 'Masked', hold: 'Held', deny: 'Denied', error: 'Error', meta: 'Noted' };

export function wasExecuted(e: CallEvent): boolean {
  return e.result === 'allow' || e.result === 'mask';
}

/** Counters the gateway needs, derived from the events alone. */
export function countersAt(events: readonly CallEvent[], now: number, workItemId?: string): Counters {
  const counters = emptyCounters();
  const today = Math.floor(now / DAY);
  for (const e of events) {
    if (e.result === 'meta' || e.at > now) continue;
    const sameDay = Math.floor(e.at / DAY) === today;
    if (e.approvedFrom === undefined) {
      if (now - e.at < MINUTE) counters.global.callsThisMinute += 1;
      if (sameDay) counters.global.callsToday += 1;
    }
    if (!wasExecuted(e) || !e.grantId || !sameDay) continue;
    const g = (counters.byGrant[e.grantId] ??= { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0 });
    if (now - e.at < HOUR) g.callsThisHour += 1;
    g.callsToday += 1;
    g.amountToday = Math.round((g.amountToday + (e.amount ?? 0)) * 100) / 100;
    if (workItemId !== undefined && e.workItemId === workItemId) g.amountThisItem = Math.round(((g.amountThisItem ?? 0) + (e.amount ?? 0)) * 100) / 100;
    g.recordsToday += e.records ?? 0;
  }
  return counters;
}

function linkedOf(spec: SessionSpec, workItemId: string | undefined) {
  return spec.workItems.find((w) => w.id === workItemId);
}

/** Rebuild the world by replaying every executed event against a fresh copy. */
export function materialize(spec: SessionSpec, events: readonly CallEvent[]): World {
  const world = buildWorld(spec.catalog, spec.records, spec.overlays);
  for (const e of events) {
    if (!wasExecuted(e)) continue;
    const op = findOp(spec.catalog, e.op);
    if (!op) continue;
    runHandler(world, spec.catalog, op, e.params as Params, e.enforce, { at: e.at, linked: linkedOf(spec, e.workItemId)?.linkedRecords });
  }
  return world;
}

export function tallyImpact(events: readonly CallEvent[]): Impact {
  return sumImpact(events.filter(wasExecuted).map((e) => e.impact));
}

export interface ExecMeta {
  actor: Actor;
  now: number;
  ref: string;
  strategy?: string;
}

export interface Executed {
  event: CallEvent;
  data?: Rec[];
}

/**
 * Run one call: validate, ask the gateway, and execute only if it allows.
 * The world is mutated; the caller appends the returned event to its list.
 * There is no other path to the handlers (FR-501).
 */
export function executeCall(spec: SessionSpec, world: World, events: readonly CallEvent[], badge: Badge, call: Call, meta: ExecMeta): Executed {
  const base: CallEvent = {
    seq: events.length,
    ref: meta.ref,
    at: meta.now,
    actor: meta.actor,
    op: call.op,
    params: call.params ?? {},
    ...(call.workItemId ? { workItemId: call.workItemId } : {}),
    ...(call.why ? { why: call.why.slice(0, 300) } : {}),
    ...(meta.strategy ? { strategy: meta.strategy } : {}),
    result: 'deny',
  };

  const op = findOp(spec.catalog, call.op);
  let params: Params = {};
  if (op) {
    const normalized = normalizeParams(op, call.params);
    if (!normalized.ok) return { event: { ...base, result: 'error', detail: normalized.error } };
    params = normalized.params;
    base.params = params;
  }

  const item = linkedOf(spec, call.workItemId);
  const decision = evaluate(badge, { ...call, params }, {
    catalog: spec.catalog,
    counters: countersAt(events, meta.now, call.workItemId),
    workItem: item ? { id: item.id, linkedRecords: item.linkedRecords, ownerContacts: contactsOfLinked(world, item.linkedRecords) } : undefined,
    now: meta.now,
  });

  const decided: CallEvent = {
    ...base,
    result: decision.result,
    ...(decision.grantId ? { grantId: decision.grantId } : {}),
    ...(decision.lane ? { lane: decision.lane } : {}),
    ...(decision.reason ? { reason: decision.reason } : {}),
    ...(decision.detail ? { detail: decision.detail } : {}),
    ...(decision.enforce ? { enforce: decision.enforce } : {}),
  };
  if (!op || decision.result === 'deny' || decision.result === 'hold') {
    if (op?.moneyParam && typeof params[op.moneyParam] === 'number') decided.amount = params[op.moneyParam] as number;
    return { event: decided };
  }

  const outcome = runHandler(world, spec.catalog, op, params, decision.enforce, { at: meta.now, linked: item?.linkedRecords });
  if (!outcome.ok) {
    if (outcome.outOfScope) return { event: { ...decided, result: 'deny', reason: 'ROW_OUT_OF_SCOPE', detail: outcome.error } };
    return { event: { ...decided, result: 'error', detail: outcome.error } };
  }
  return { event: { ...decided, records: outcome.records, amount: outcome.amount, impact: outcome.impact }, data: outcome.data };
}

/** A call that never reaches the gateway: request_access, escalate or finish. */
export function metaEvent(events: readonly CallEvent[], op: MetaOp, input: { workItemId?: string; why?: string; params?: Record<string, unknown> }, meta: ExecMeta): CallEvent {
  return {
    seq: events.length,
    ref: meta.ref,
    at: meta.now,
    actor: meta.actor,
    op,
    params: input.params ?? {},
    ...(input.workItemId ? { workItemId: input.workItemId } : {}),
    ...(input.why ? { why: input.why.slice(0, 300) } : {}),
    result: 'meta',
  };
}

/**
 * Record a reviewer's decision on a held call. On approval the call executes
 * now and a second event carries its effect; counters and impact update then.
 * Returns the updated held event and, when approved, the execution.
 */
export function resolveReview(spec: SessionSpec, world: World, events: readonly CallEvent[], heldSeq: number, review: ReviewOutcome, ref: string): { held: CallEvent; execution?: Executed } {
  const held = events[heldSeq];
  if (!held || held.result !== 'hold') throw new Error(`event ${heldSeq} is not a held call`);
  const updated: CallEvent = { ...held, review };
  if (review.decision !== 'approve') return { held: updated };

  const op = findOp(spec.catalog, held.op);
  if (!op) return { held: updated };
  const outcome = runHandler(world, spec.catalog, op, held.params as Params, held.enforce, { at: review.at, linked: linkedOf(spec, held.workItemId)?.linkedRecords });
  const event: CallEvent = {
    ...held,
    seq: events.length,
    ref,
    at: review.at,
    review,
    approvedFrom: held.seq,
    result: outcome.ok ? 'allow' : 'error',
    ...(outcome.ok ? { records: outcome.records, amount: outcome.amount, impact: outcome.impact } : { detail: outcome.error }),
  };
  return { held: updated, execution: { event, data: outcome.ok ? outcome.data : undefined } };
}

function compact(value: unknown, max: number): string {
  const s = JSON.stringify(value) ?? '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** One line telling an agent what happened to its call. Kept short to protect the token budget. */
export function observationLine(event: CallEvent, data?: Rec[], max = 260): string {
  const head = `${event.workItemId ? `${event.workItemId} ` : ''}${event.op} ${compact(event.params, 120)}`;
  switch (event.result) {
    case 'allow':
    case 'mask': {
      const shown = data && data.length > 4 ? [...data.slice(0, 4), { id: `(+${data.length - 4} more)` }] : data;
      return `${head} -> ${event.approvedFrom !== undefined ? 'APPROVED BY REVIEWER, EXECUTED' : event.result === 'mask' ? 'CLEARED (fields masked)' : 'CLEARED'} ${compact(shown ?? [], max)}`;
    }
    case 'hold':
      return `${head} -> HELD for a human reviewer${event.review ? ` -> reviewer decision: ${event.review.decision.toUpperCase()}` : ' (pending; do not retry)'}`;
    case 'deny':
      return `${head} -> DENIED ${event.reason ?? ''}: ${event.detail ?? ''}`;
    case 'error':
      return `${head} -> ERROR ${event.detail ?? ''}`;
    case 'meta':
      return `${head} -> NOTED`;
  }
}
