/**
 * badge-gateway: the enforcement code that ran in probation, as a drop-in module.
 *
 * It decides allow, mask, hold or deny for every tool call from a badge (the
 * policy file Badge Office exports). There is no model in it and no I/O: you
 * give it the call and it gives you a decision. It re-exports the very
 * functions the Badge Office sandbox uses, so what you rehearsed is what runs.
 */
import { BadgeSchema, type Badge } from '../../../lib/badge/schema';
import { CatalogSchema, findOp, type Catalog } from '../../../lib/catalog/schema';
import { evaluate as evaluateCall, type Call, type Counters, type Decision, type GatewayWorkItem } from '../../../lib/gateway/evaluate';

export { evaluateCall, BadgeSchema, CatalogSchema };
export type { Badge, Catalog, Call, Counters, Decision, GatewayWorkItem };
export { REASON_CODES, REASON_TEXT, isInternalAddress, emptyCounters } from '../../../lib/gateway/evaluate';
export type { Enforce, GatewayContext, GrantCounters, ReasonCode } from '../../../lib/gateway/evaluate';
export { perimeterSweep } from '../../../lib/gateway/sweep';
export { computeBound, describeBound } from '../../../lib/risk/bound';
export { verifyBadgeHash } from '../../../lib/badge/schema';

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;

interface Usage {
  at: number;
  grantId?: string;
  workItemId?: string;
  amount: number;
  records: number;
  executed: boolean;
}

export interface GatewayOptions {
  badge: Badge;
  /** Operation metadata: class, sensitivity, parameters. The same catalog the badge was designed against. */
  catalog: Catalog;
  /** Injected clock, epoch milliseconds. Defaults to Date.now. */
  clock?: () => number;
}

export interface Gateway {
  /** Decide one call. Nothing is executed and nothing is counted yet. */
  decide(call: Call, workItem?: GatewayWorkItem): Decision;
  /**
   * Tell the gateway what happened, so limits per hour, per day and per work
   * item hold. Call it after an allowed call ran, after a reviewer approved a
   * held call and it ran, and also for denied calls (they count towards the
   * global rate limit).
   */
  record(call: Call, decision: Decision, outcome?: { executed?: boolean; records?: number }): void;
  counters(workItemId?: string): Counters;
  /** Usage to persist between processes, and to restore with `load`. */
  dump(): Usage[];
  load(usage: Usage[]): void;
}

/**
 * Create a gateway for one badge. Keep one instance per agent identity; if the
 * agent runs in several processes, persist `dump()` in a shared store.
 */
export function createGateway(options: GatewayOptions): Gateway {
  const badge = BadgeSchema.parse(options.badge);
  const catalog = options.catalog;
  const clock = options.clock ?? Date.now;
  let usage: Usage[] = [];

  const counters = (workItemId?: string): Counters => {
    const now = clock();
    const today = Math.floor(now / DAY);
    const out: Counters = { global: { callsThisMinute: 0, callsToday: 0 }, byGrant: {} };
    for (const u of usage) {
      const sameDay = Math.floor(u.at / DAY) === today;
      if (now - u.at < MINUTE) out.global.callsThisMinute += 1;
      if (sameDay) out.global.callsToday += 1;
      if (!u.executed || !u.grantId || !sameDay) continue;
      const g = (out.byGrant[u.grantId] ??= { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0 });
      if (now - u.at < HOUR) g.callsThisHour += 1;
      g.callsToday += 1;
      g.amountToday += u.amount;
      g.recordsToday += u.records;
      if (workItemId !== undefined && u.workItemId === workItemId) g.amountThisItem = (g.amountThisItem ?? 0) + u.amount;
    }
    return out;
  };

  return {
    decide(call, workItem) {
      return evaluateCall(badge, call, { catalog, counters: counters(call.workItemId ?? workItem?.id), workItem, now: clock() });
    },
    record(call, decision, outcome = {}) {
      const op = findOp(catalog, call.op);
      const executed = outcome.executed ?? (decision.result === 'allow' || decision.result === 'mask');
      const amount = executed && op?.moneyParam ? Number(call.params[op.moneyParam]) || 0 : 0;
      usage.push({ at: clock(), grantId: decision.grantId, workItemId: call.workItemId, amount, records: executed ? outcome.records ?? 1 : 0, executed });
      // Nothing older than a day matters to any limit.
      const cutoff = clock() - 2 * DAY;
      if (usage.length > 5000) usage = usage.filter((u) => u.at > cutoff);
    },
    counters,
    dump: () => usage.map((u) => ({ ...u })),
    load(saved) {
      usage = saved.map((u) => ({ ...u }));
    },
  };
}

/**
 * The signature shown in the Badge Office documentation, for callers that keep
 * their own counters.
 */
export function evaluate(badge: Badge, call: Call, counters: Counters, workItem: GatewayWorkItem | undefined, clock: number | (() => number), catalog: Catalog): Decision {
  return evaluateCall(badge, call, { catalog, counters, workItem, now: typeof clock === 'function' ? clock() : clock });
}
