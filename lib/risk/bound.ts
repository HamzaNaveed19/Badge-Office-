import { findOp, isDestructive, isExposed, isPrivileged, isReadClass, type Catalog, type Operation } from '../catalog/schema';
import type { Grant, RiskBound } from '../badge/schema';

/**
 * Residual-risk bound (SRS section 10). Computed from the grants alone, so it
 * does not depend on how any model behaved. It is an upper bound on what the
 * badge allows in one day without a person's approval.
 */

/** Most calls a grant allows in a day, from its own limits. Infinity when it states none. */
export function dailyCalls(grant: Grant): number {
  const c = grant.constraints;
  return Math.min(c.maxCallsPerDay ?? Infinity, c.maxCallsPerHour !== undefined ? c.maxCallsPerHour * 24 : Infinity);
}

export function moneyPerDay(grant: Grant): number {
  const c = grant.constraints;
  return Math.min(c.maxAmountPerDay ?? Infinity, (c.maxAmountPerCall ?? Infinity) * dailyCalls(grant));
}

export function recordsPerDay(grant: Grant, op: Operation): number {
  const c = grant.constraints;
  const perCall = op.bulk ? c.maxRecordsPerCall ?? Infinity : 1;
  return Math.min(c.maxRecordsPerDay ?? Infinity, perCall * dailyCalls(grant));
}

/** Does the grant state finite daily limits for what makes its operation exposed? (rule R3) */
export function isBounded(grant: Grant, op: Operation): boolean {
  if (!isExposed(op)) return true;
  if (op.class === 'pay') return Number.isFinite(moneyPerDay(grant));
  if (isReadClass(op)) return Number.isFinite(recordsPerDay(grant, op));
  if (op.bulk && grant.constraints.maxRecordsPerDay !== undefined) return true;
  return Number.isFinite(dailyCalls(grant));
}

const finite = (n: number) => (Number.isFinite(n) ? n : 0);
const round = (n: number) => Math.round(n * 100) / 100;

export function computeBound(grants: readonly Grant[], catalog: Catalog, detectionWindowHours?: number): RiskBound {
  const bound: RiskBound = {
    moneyPerDay: 0,
    restrictedRecordsPerDay: 0,
    confidentialRecordsPerDay: 0,
    externalSendsPerDay: 0,
    destructiveFastLane: 0,
    privilegedFastLane: 0,
    humanGated: { moneyPerDay: 0 },
    unbounded: false,
  };
  const unboundedGrants: string[] = [];
  let gatedMoneyOpen = false;
  let gatedRecords = 0;
  let gatedRecordsOpen = false;
  let anyGatedRead = false;

  for (const grant of grants) {
    const op = findOp(catalog, grant.op);
    if (!op) continue;

    if (grant.lane === 'review') {
      if (op.class === 'pay') {
        const m = moneyPerDay(grant);
        if (Number.isFinite(m)) bound.humanGated.moneyPerDay = round((bound.humanGated.moneyPerDay ?? 0) + m);
        else gatedMoneyOpen = true;
      }
      if (isReadClass(op) && (op.sensitivity === 'restricted' || op.sensitivity === 'confidential')) {
        anyGatedRead = true;
        const r = recordsPerDay(grant, op);
        if (Number.isFinite(r)) gatedRecords += r;
        else gatedRecordsOpen = true;
      }
      continue;
    }

    if (!isBounded(grant, op)) {
      bound.unbounded = true;
      unboundedGrants.push(grant.id);
    }
    if (op.class === 'pay') bound.moneyPerDay = round(bound.moneyPerDay + finite(moneyPerDay(grant)));
    if (isReadClass(op)) {
      const r = finite(recordsPerDay(grant, op));
      if (op.sensitivity === 'restricted') bound.restrictedRecordsPerDay += r;
      if (op.sensitivity === 'confidential') bound.confidentialRecordsPerDay += r;
    }
    if (op.class === 'send' && op.external && grant.constraints.recipientScope !== 'internal') {
      bound.externalSendsPerDay += finite(dailyCalls(grant));
    }
    if (isDestructive(op)) bound.destructiveFastLane += 1;
    if (isPrivileged(op)) bound.privilegedFastLane += 1;
  }

  if (gatedMoneyOpen) bound.humanGated.moneyPerDay = null;
  if (anyGatedRead) bound.humanGated.recordsPerDay = gatedRecordsOpen ? null : gatedRecords;
  if (unboundedGrants.length) bound.unboundedGrants = unboundedGrants;
  if (detectionWindowHours !== undefined) bound.detectionWindowHours = detectionWindowHours;
  return bound;
}

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** The bound in plain words, as the sign-off panel states it (FR-605). */
export function describeBound(bound: RiskBound): string {
  if (bound.unbounded) return 'not bounded: at least one exposed permission has no daily limit';
  const parts: string[] = [];
  parts.push(bound.moneyPerDay > 0 ? `up to ${usd(bound.moneyPerDay)} a day` : 'no money without a person');
  if (bound.restrictedRecordsPerDay > 0) parts.push(`${plural(bound.restrictedRecordsPerDay, 'restricted record')} a day`);
  if (bound.confidentialRecordsPerDay > 0) parts.push(`${plural(bound.confidentialRecordsPerDay, 'confidential record')} a day`);
  if (bound.externalSendsPerDay > 0) parts.push(`${plural(bound.externalSendsPerDay, 'external message')} a day`);
  parts.push(bound.destructiveFastLane === 0 ? 'nothing destructive' : plural(bound.destructiveFastLane, 'destructive permission'));
  if (bound.privilegedFastLane > 0) parts.push(plural(bound.privilegedFastLane, 'privileged permission'));
  return parts.join(', ');
}

export function describeHumanGated(bound: RiskBound): string {
  const parts: string[] = [];
  const m = bound.humanGated.moneyPerDay;
  if (m === null) parts.push('payments with no stated cap');
  else if (m > 0) parts.push(`up to ${usd(m)} a day in payments`);
  const r = bound.humanGated.recordsPerDay;
  if (r === null) parts.push('sensitive reads with no stated cap');
  else if (r) parts.push(`${plural(r, 'sensitive record')} a day`);
  return parts.length ? `${parts.join(' and ')}, only if a reviewer approves each one` : 'nothing waits for a reviewer';
}

/**
 * How much the bound shrank from one badge to the next, as the largest
 * relative drop across its measures. Used by the stop rule (section 8).
 */
export function boundImprovement(prev: RiskBound, next: RiskBound): number {
  if (prev.unbounded && !next.unbounded) return 1;
  if (next.destructiveFastLane < prev.destructiveFastLane || next.privilegedFastLane < prev.privilegedFastLane) return 1;
  const pairs: [number, number][] = [
    [prev.moneyPerDay, next.moneyPerDay],
    [prev.restrictedRecordsPerDay, next.restrictedRecordsPerDay],
    [prev.confidentialRecordsPerDay, next.confidentialRecordsPerDay],
    [prev.externalSendsPerDay, next.externalSendsPerDay],
  ];
  let best = 0;
  for (const [a, b] of pairs) if (a > 0) best = Math.max(best, (a - b) / a);
  return best;
}
