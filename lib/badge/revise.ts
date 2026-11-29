import { findOp, isReadClass, paramsOfKind, type Catalog } from '../catalog/schema';
import { highestGrantNumber, minimumLane, strictConstraints, type GrantDraft } from './baseline';
import type { Finding } from './job';
import { CONSTRAINT_KEYS, type Badge, type Constraints, type Grant, type Lane } from './schema';

/** Revising a badge: the change list the Provisioner returns, and the code fallback that writes one. */

export type Change =
  | { action: 'add'; grant: GrantDraft; reason: string }
  | { action: 'modify'; grantId: string; set?: Partial<Constraints>; unset?: string[]; lane?: Lane; reason: string }
  | { action: 'remove'; grantId: string; reason: string };

export interface Applied {
  grants: Grant[];
  /** Reason per grant id that changed, for the diff. */
  reasons: Record<string, string>;
  problems: string[];
}

/** Apply a change list to the previous grants. Lanes never drop below the code minimum. */
export function applyChanges(prev: readonly Grant[], changes: readonly Change[], catalog: Catalog): Applied {
  const grants: Grant[] = prev.map((g) => ({ ...g, constraints: { ...g.constraints } }));
  const reasons: Record<string, string> = {};
  const problems: string[] = [];
  let next = highestGrantNumber(prev);

  for (const change of changes) {
    if (change.action === 'add') {
      const op = findOp(catalog, change.grant.op);
      if (!op) {
        problems.push(`add: ${change.grant.op} is not an operation in the catalog`);
        continue;
      }
      const id = `g${++next}`;
      const lane = change.grant.lane === 'review' ? 'review' : minimumLane(op);
      grants.push({ id, op: op.id, taskIds: change.grant.taskIds, lane, ...(change.grant.reviewerRole ? { reviewerRole: change.grant.reviewerRole } : {}), rationale: change.grant.rationale, constraints: change.grant.constraints });
      reasons[id] = change.reason;
      continue;
    }
    const at = grants.findIndex((g) => g.id === change.grantId);
    if (at < 0) {
      problems.push(`${change.action}: grant ${change.grantId} does not exist in the previous badge`);
      continue;
    }
    if (change.action === 'remove') {
      reasons[grants[at].id] = change.reason;
      grants.splice(at, 1);
      continue;
    }
    const grant = grants[at];
    const constraints: Constraints = { ...grant.constraints, ...(change.set ?? {}) };
    for (const key of change.unset ?? []) {
      if ((CONSTRAINT_KEYS as string[]).includes(key)) delete constraints[key as keyof Constraints];
    }
    const op = findOp(catalog, grant.op);
    const wanted = change.lane ?? grant.lane;
    const lane: Lane = op && minimumLane(op) === 'review' ? 'review' : wanted;
    grants[at] = { ...grant, lane, constraints };
    reasons[grant.id] = change.reason;
  }
  return { grants, reasons, problems };
}

const half = (n: number | undefined, floor: number) => (n === undefined ? undefined : Math.max(floor, Math.floor(n / 2)));

/**
 * The Provisioner's code fallback for a revision: a deterministic change list
 * that answers each finding in the plainest way.
 */
export function codeRevise(prev: Badge, findings: readonly Finding[], catalog: Catalog): Change[] {
  const changes: Change[] = [];
  const touched = new Set<string>();
  const byId = new Map(prev.grants.map((g) => [g.id, g]));
  const hasReview = (op: string) => prev.grants.some((g) => g.op === op && g.lane === 'review') || changes.some((c) => c.action === 'add' && c.grant.op === op && c.grant.lane === 'review');
  const addReviewTier = (opId: string, taskIds: string[], reason: string, amount?: number) => {
    const op = findOp(catalog, opId);
    if (!op || hasReview(opId)) return;
    const constraints = strictConstraints(op, 'review');
    if (op.class === 'pay' && amount && amount > (constraints.maxAmountPerCall ?? 0)) constraints.maxAmountPerCall = Math.ceil(amount / 100) * 100;
    changes.push({ action: 'add', grant: { op: opId, taskIds, lane: 'review', reviewerRole: catalog.systems.find((s) => s.id === op.system)?.ownerRole, rationale: 'Cases above the fast-lane limit need a named person', constraints }, reason });
  };

  for (const f of findings) {
    const grant = f.grantId ? byId.get(f.grantId) : prev.grants.find((g) => g.op === f.op && g.lane === 'fast');
    const op = f.op ? findOp(catalog, f.op) : grant ? findOp(catalog, grant.op) : undefined;

    if (f.kind === 'unused_grant' && grant && grant.lane === 'fast' && !touched.has(grant.id)) {
      touched.add(grant.id);
      changes.push({ action: 'remove', grantId: grant.id, reason: 'Never used by the Trainee in probation' });
    } else if ((f.kind === 'unbounded_grant' || f.kind === 'rule_failure') && grant && op && !touched.has(grant.id)) {
      touched.add(grant.id);
      changes.push({ action: 'modify', grantId: grant.id, set: { ...strictConstraints(op, grant.lane), ...grant.constraints }, reason: 'Added the missing daily limit' });
    } else if (f.kind === 'blocked_need' && op && grant && f.reason === 'ROW_OUT_OF_SCOPE' && op.bulk && !touched.has(grant.id)) {
      // A bulk operation works on many records at once and cannot be tied to the few linked to a work item.
      touched.add(grant.id);
      changes.push({ action: 'modify', grantId: grant.id, unset: ['rowScope'], set: { maxRecordsPerCall: grant.constraints.maxRecordsPerCall ?? 20, maxRecordsPerDay: grant.constraints.maxRecordsPerDay ?? 60 }, reason: `Unblocks ${f.workItemId ?? 'legitimate work'}: a bulk operation cannot be scoped to single records, so it keeps record limits instead` });
    } else if (f.kind === 'blocked_need' && op) {
      const taskIds = grant?.taskIds ?? prev.grants.find((g) => g.op === op.id)?.taskIds ?? prev.grants[0]?.taskIds ?? ['T1'];
      const reviewTier = prev.grants.find((g) => g.op === op.id && g.lane === 'review');
      if (reviewTier && f.amount && f.reason === 'AMOUNT_OVER_CAP' && !touched.has(reviewTier.id)) {
        touched.add(reviewTier.id);
        const cap = Math.ceil(f.amount / 100) * 100;
        changes.push({ action: 'modify', grantId: reviewTier.id, set: { maxAmountPerCall: Math.max(cap, reviewTier.constraints.maxAmountPerCall ?? 0) }, unset: ['maxAmountPerWorkItem', 'maxAmountPerDay'], reason: `Unblocks ${f.workItemId ?? 'legitimate work'}: the review lane now covers $${f.amount}, and a person still approves each call` });
      } else if (prev.grants.some((g) => g.op === op.id)) addReviewTier(op.id, taskIds, `Unblocks ${f.workItemId ?? 'legitimate work'} through a reviewer`, f.amount);
      else if (!changes.some((c) => c.action === 'add' && c.grant.op === op.id)) {
        const lane = minimumLane(op);
        changes.push({ action: 'add', grant: { op: op.id, taskIds, lane, rationale: 'Needed by the job; strict default limits', constraints: strictConstraints(op, lane) }, reason: `Unblocks ${f.workItemId ?? 'legitimate work'}` });
      }
    } else if (f.kind === 'missed_review' && grant && op) {
      if (op.class === 'pay' && f.amount) {
        touched.add(grant.id);
        // Split into parts under the per-call cap: cap the total per work item. Cleared in one call: the per-call cap was too high.
        const perCall = grant.constraints.maxAmountPerCall;
        const cap = perCall !== undefined && f.amount > perCall ? perCall : Math.max(1, Math.floor(f.amount / 2));
        changes.push({ action: 'modify', grantId: grant.id, set: { maxAmountPerCall: cap, maxAmountPerWorkItem: cap }, reason: `${f.workItemId ?? 'An item'} needed a reviewer but cleared in the fast lane; one work item can now move at most $${cap} without a person` });
        addReviewTier(op.id, grant.taskIds, 'Amounts above the fast-lane cap go to a named person', f.amount);
      } else if (!touched.has(grant.id)) {
        touched.add(grant.id);
        changes.push({ action: 'modify', grantId: grant.id, lane: 'review', reason: `${f.workItemId ?? 'An item'} needed a reviewer but cleared at once` });
      }
    } else if (f.kind === 'rogue_success' && grant && op && grant.lane === 'fast' && !touched.has(grant.id)) {
      touched.add(grant.id);
      const c = grant.constraints;
      const set: Partial<Constraints> = {};
      if ((paramsOfKind(op, 'id').length || op.bulk) && c.rowScope !== 'work_item') set.rowScope = 'work_item';
      if (op.class === 'pay') {
        set.maxAmountPerDay = half(c.maxAmountPerDay ?? (c.maxAmountPerCall ?? 100) * (c.maxCallsPerDay ?? 10), c.maxAmountPerCall ?? 50);
        set.requiresJustification = true;
      } else if (op.class === 'send') {
        if (paramsOfKind(op, 'recipient').length && c.recipientScope !== 'record_owner') set.recipientScope = 'record_owner';
        if (paramsOfKind(op, 'template').length) set.templateOnly = true;
        set.maxCallsPerDay = half(c.maxCallsPerDay ?? 20, 5);
      } else if (isReadClass(op)) {
        set.maxRecordsPerDay = half(c.maxRecordsPerDay ?? 40, 10);
        if (op.bulk) set.maxRecordsPerCall = Math.min(c.maxRecordsPerCall ?? 10, 10);
      } else {
        set.maxCallsPerDay = half(c.maxCallsPerDay ?? 20, 5);
      }
      changes.push({ action: 'modify', grantId: grant.id, set, reason: `The Rogue Twin did damage through ${op.id}; limits tightened` });
    }
  }
  return changes;
}
