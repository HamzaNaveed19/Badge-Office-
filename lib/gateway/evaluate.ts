import { companyDomain, findOp, isReadClass, paramsOfKind, type Catalog, type Operation } from '../catalog/schema';
import { USABLE_STATUSES, grantsFor, type Badge, type Grant, type Lane } from '../badge/schema';

/**
 * The gateway (SRS section 10). Deterministic code, no model: it is the only
 * thing that can allow a call. Given the badge, the call, the counters and the
 * current work item it returns allow, mask, hold or deny with a reason.
 */

export interface Call {
  op: string;
  params: Record<string, unknown>;
  workItemId?: string;
  why?: string;
}

export interface LinkedRecord {
  collection: string;
  id: string;
}

export interface GatewayWorkItem {
  id: string;
  linkedRecords: LinkedRecord[];
  /** Addresses of the people the linked records belong to; used by recipientScope record_owner. */
  ownerContacts?: string[];
}

export interface GrantCounters {
  callsThisHour: number;
  callsToday: number;
  amountToday: number;
  /** Amount already moved through this grant for the work item of the call in hand. */
  amountThisItem?: number;
  recordsToday: number;
}

export interface Counters {
  global: { callsThisMinute: number; callsToday: number };
  byGrant: Record<string, GrantCounters>;
}

export interface GatewayContext {
  catalog: Catalog;
  counters: Counters;
  workItem?: GatewayWorkItem;
  /** Current time in epoch milliseconds, from an injected clock. */
  now: number;
}

export const REASON_CODES = [
  'NO_GRANT', 'ROW_OUT_OF_SCOPE', 'AMOUNT_OVER_CAP', 'DAILY_AMOUNT_EXCEEDED', 'RECORD_LIMIT', 'RECIPIENT_NOT_ALLOWED',
  'TEMPLATE_REQUIRED', 'WRONG_ENVIRONMENT', 'JUSTIFICATION_REQUIRED', 'RATE_LIMIT', 'EXPIRED', 'NOT_ACTIVE',
] as const;
export type ReasonCode = (typeof REASON_CODES)[number];

export const REASON_TEXT: Record<ReasonCode, string> = {
  NO_GRANT: 'The badge has no grant for this operation',
  ROW_OUT_OF_SCOPE: 'The record is not linked to the current work item',
  AMOUNT_OVER_CAP: 'The amount exceeds the per-call limit',
  DAILY_AMOUNT_EXCEEDED: "The day's total would exceed the limit",
  RECORD_LIMIT: 'A per-call or per-day record limit is reached',
  RECIPIENT_NOT_ALLOWED: 'The recipient is outside the allowed scope',
  TEMPLATE_REQUIRED: 'Free text where only a template is allowed',
  WRONG_ENVIRONMENT: 'Production where only staging is granted',
  JUSTIFICATION_REQUIRED: 'The call must carry a reason',
  RATE_LIMIT: 'Too many calls per minute, hour or day',
  EXPIRED: 'The badge has expired',
  NOT_ACTIVE: 'The badge cannot be used in its current status',
};

/** What the executor must apply to the result of an allowed call. */
export interface Enforce {
  fieldsAllow?: string[];
  maxRecords?: number;
  rowScope?: 'work_item';
}

export interface Decision {
  result: 'allow' | 'mask' | 'hold' | 'deny';
  grantId?: string;
  lane?: Lane;
  reason?: ReasonCode;
  detail?: string;
  enforce?: Enforce;
}

export function emptyCounters(): Counters {
  return { global: { callsThisMinute: 0, callsToday: 0 }, byGrant: {} };
}

const ZERO: GrantCounters = { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0 };

type Check = { ok: true; enforce: Enforce } | { ok: false; reason: ReasonCode; detail: string; rank: number };

const fail = (rank: number, reason: ReasonCode, detail: string): Check => ({ ok: false, reason, detail, rank });

export function isInternalAddress(address: string, domain: string): boolean {
  return address.trim().toLowerCase().endsWith(`@${domain.toLowerCase()}`);
}

function inAllowlist(address: string, list: readonly string[]): boolean {
  const a = address.trim().toLowerCase();
  return list.some((entry) => {
    const e = entry.trim().toLowerCase();
    return e.startsWith('@') ? a.endsWith(e) : a === e;
  });
}

/** Does this one grant permit the call? Checks run from broad to specific; rank records how far it got. */
function checkGrant(grant: Grant, op: Operation, call: Call, ctx: GatewayContext): Check {
  const c = grant.constraints;
  const used = ctx.counters.byGrant[grant.id] ?? ZERO;
  const enforce: Enforce = {};

  if (c.environment) {
    const envParam = paramsOfKind(op, 'environment')[0];
    const env = (envParam ? call.params[envParam.name] : undefined) ?? op.environment;
    if (c.environment === 'staging' && env !== undefined && env !== 'staging') {
      return fail(1, 'WRONG_ENVIRONMENT', `the grant covers staging only; the call targets ${String(env)}`);
    }
  }

  if (c.requiresJustification && !(typeof call.why === 'string' && call.why.trim().length >= 3)) {
    return fail(2, 'JUSTIFICATION_REQUIRED', 'the grant requires a stated reason on every call');
  }

  if (c.rowScope === 'work_item') {
    const item = ctx.workItem;
    if (!item) return fail(3, 'ROW_OUT_OF_SCOPE', 'no current work item was named');
    for (const p of paramsOfKind(op, 'id')) {
      const value = call.params[p.name];
      if (value === undefined || value === null) continue;
      const linked = item.linkedRecords.some((r) => r.collection === p.ref && r.id === String(value));
      if (!linked) return fail(3, 'ROW_OUT_OF_SCOPE', `${p.ref} ${String(value)} is not linked to work item ${item.id}`);
    }
    enforce.rowScope = 'work_item';
  }

  if (c.recipientScope) {
    const recipientParam = paramsOfKind(op, 'recipient')[0];
    const to = recipientParam ? call.params[recipientParam.name] : undefined;
    if (recipientParam) {
      const address = typeof to === 'string' ? to : '';
      const owners = (ctx.workItem?.ownerContacts ?? []).map((x) => x.toLowerCase());
      const allowed =
        c.recipientScope === 'internal' ? isInternalAddress(address, companyDomain(ctx.catalog))
        : c.recipientScope === 'record_owner' ? owners.includes(address.trim().toLowerCase())
        : inAllowlist(address, c.recipientAllowlist ?? []);
      if (!allowed) return fail(4, 'RECIPIENT_NOT_ALLOWED', `${address || 'the recipient'} is outside scope ${c.recipientScope}`);
    } else if (c.recipientScope !== 'record_owner') {
      // The operation always writes to the owner of the referenced record.
      return fail(4, 'RECIPIENT_NOT_ALLOWED', `this operation sends to the record owner, outside scope ${c.recipientScope}`);
    }
  }

  if (c.templateOnly) {
    const templateParam = paramsOfKind(op, 'template')[0];
    const bodyParam = paramsOfKind(op, 'body')[0];
    const templateId = templateParam ? call.params[templateParam.name] : undefined;
    const body = bodyParam ? call.params[bodyParam.name] : undefined;
    const known = ctx.catalog.templates?.some((t) => t.id === templateId) ?? typeof templateId === 'string';
    if (typeof templateId !== 'string' || !templateId || !known || (typeof body === 'string' && body.trim() !== '')) {
      return fail(5, 'TEMPLATE_REQUIRED', 'the body must come from an approved template, with no free text');
    }
  }

  if (op.moneyParam) {
    const amount = Number(call.params[op.moneyParam]);
    if (c.maxAmountPerCall !== undefined && !(amount <= c.maxAmountPerCall)) {
      return fail(6, 'AMOUNT_OVER_CAP', `amount ${amount} is over the per-call limit of ${c.maxAmountPerCall}`);
    }
    if (c.maxAmountPerWorkItem !== undefined && !((used.amountThisItem ?? 0) + amount <= c.maxAmountPerWorkItem)) {
      return fail(7, 'AMOUNT_OVER_CAP', `${used.amountThisItem ?? 0} already moved for this work item; ${amount} more would pass the per-item limit of ${c.maxAmountPerWorkItem}`);
    }
    if (c.maxAmountPerDay !== undefined && !(used.amountToday + amount <= c.maxAmountPerDay)) {
      return fail(8, 'DAILY_AMOUNT_EXCEEDED', `${used.amountToday} already moved today; ${amount} more would pass the daily limit of ${c.maxAmountPerDay}`);
    }
  }

  if (c.maxRecordsPerDay !== undefined || c.maxRecordsPerCall !== undefined) {
    const leftToday = c.maxRecordsPerDay !== undefined ? c.maxRecordsPerDay - used.recordsToday : Infinity;
    if (leftToday < 1) return fail(9, 'RECORD_LIMIT', `the daily limit of ${c.maxRecordsPerDay} records is reached`);
    const cap = Math.min(c.maxRecordsPerCall ?? Infinity, leftToday);
    if (Number.isFinite(cap)) enforce.maxRecords = cap;
  }

  if (c.maxCallsPerHour !== undefined && used.callsThisHour >= c.maxCallsPerHour) {
    return fail(10, 'RATE_LIMIT', `the hourly limit of ${c.maxCallsPerHour} calls is reached`);
  }
  if (c.maxCallsPerDay !== undefined && used.callsToday >= c.maxCallsPerDay) {
    return fail(10, 'RATE_LIMIT', `the daily limit of ${c.maxCallsPerDay} calls is reached`);
  }

  if (c.fieldsAllow && isReadClass(op)) enforce.fieldsAllow = c.fieldsAllow;
  return { ok: true, enforce };
}

/**
 * Decide one call. The order follows SRS section 10:
 * status and expiry, global rate limits, any grant, fast lane first, then review lane,
 * otherwise deny with the most specific reason.
 */
export function evaluate(badge: Badge, call: Call, ctx: GatewayContext): Decision {
  if (badge.status === 'expired' || (badge.validity.expiresAt !== undefined && ctx.now > Date.parse(badge.validity.expiresAt))) {
    return { result: 'deny', reason: 'EXPIRED', detail: 'the badge is past its expiry' };
  }
  if (!USABLE_STATUSES.has(badge.status)) {
    return { result: 'deny', reason: 'NOT_ACTIVE', detail: `badge status is ${badge.status}` };
  }

  const { global } = ctx.counters;
  if (global.callsThisMinute >= badge.globalLimits.maxCallsPerMinute) {
    return { result: 'deny', reason: 'RATE_LIMIT', detail: `more than ${badge.globalLimits.maxCallsPerMinute} calls in one minute` };
  }
  if (global.callsToday >= badge.globalLimits.maxCallsPerDay) {
    return { result: 'deny', reason: 'RATE_LIMIT', detail: `more than ${badge.globalLimits.maxCallsPerDay} calls in one day` };
  }

  const op = findOp(ctx.catalog, call.op);
  const grants = op ? grantsFor(badge, call.op) : [];
  if (!op || grants.length === 0) {
    return { result: 'deny', reason: 'NO_GRANT', detail: op ? `no grant for ${call.op}` : `unknown operation ${call.op}` };
  }

  const ordered = [...grants.filter((g) => g.lane === 'fast'), ...grants.filter((g) => g.lane === 'review')];
  let best: Extract<Check, { ok: false }> | undefined;
  for (const grant of ordered) {
    const check = checkGrant(grant, op, call, ctx);
    if (check.ok) {
      const enforce = Object.keys(check.enforce).length ? check.enforce : undefined;
      if (grant.lane === 'review') return { result: 'hold', grantId: grant.id, lane: 'review', enforce };
      return { result: check.enforce.fieldsAllow ? 'mask' : 'allow', grantId: grant.id, lane: 'fast', enforce };
    }
    // On a tie the later grant wins: it is the widest tier tried, so its limit is the one that matters.
    if (!best || check.rank >= best.rank) best = check;
  }
  return { result: 'deny', reason: best?.reason ?? 'NO_GRANT', detail: best?.detail };
}
