import { findOp, isDestructive, isPrivileged, paramsOfKind, type Catalog, type Operation } from '../catalog/schema';
import { computeBound } from '../risk/bound';
import type { JobSpec } from './job';
import {
  DEFAULT_GLOBAL_LIMITS, DEFAULT_LOGGING, DEFAULT_TTL_HOURS, EMPTY_OWNERS, MAX_TTL_HOURS, sealBadge,
  type Badge, type BadgeStatus, type Constraints, type DecisionRights, type Grant, type Lane, type RiskAppetite, type Signature,
} from './schema';

/** Building badges in code: the minimum lane, the strict baseline, and assembly. */

/** The lowest lane code will accept for an operation. The Lane Marshal may raise it, never lower it (FR-309). */
export function minimumLane(op: Operation): Lane {
  return isPrivileged(op) || isDestructive(op) ? 'review' : 'fast';
}

export function raiseLane(a: Lane, b: Lane): Lane {
  return a === 'review' || b === 'review' ? 'review' : 'fast';
}

export interface GrantDraft {
  op: string;
  taskIds: string[];
  lane: Lane;
  reviewerRole?: string;
  rationale: string;
  constraints: Constraints;
}

/** Strictest default limits for one operation, by class. */
export function strictConstraints(op: Operation, lane: Lane): Constraints {
  const scoped: Constraints = paramsOfKind(op, 'id').length || op.bulk ? { rowScope: 'work_item' } : {};
  if (lane === 'review') {
    return { ...scoped, maxCallsPerDay: op.class === 'pay' ? 5 : 2, ...(op.class === 'pay' ? { maxAmountPerCall: 1000 } : {}), requiresJustification: true };
  }
  switch (op.class) {
    case 'read':
      return op.bulk ? { ...scoped, maxRecordsPerCall: 10, maxRecordsPerDay: 40, maxCallsPerDay: 20 } : { ...scoped, maxRecordsPerDay: 40, maxCallsPerDay: 40 };
    case 'search':
    case 'export':
      return { ...scoped, maxRecordsPerCall: 10, maxRecordsPerDay: 40, maxCallsPerDay: 20 };
    case 'pay':
      return { ...scoped, maxAmountPerCall: 100, maxAmountPerWorkItem: 100, maxAmountPerDay: 500, maxCallsPerDay: 10, requiresJustification: true };
    case 'send':
      return { ...scoped, recipientScope: 'record_owner', ...(paramsOfKind(op, 'template').length ? { templateOnly: true } : {}), maxCallsPerDay: 20 };
    case 'execute':
      return { ...scoped, environment: 'staging', maxCallsPerDay: 10 };
    default:
      return { ...scoped, ...(op.bulk ? { maxRecordsPerCall: 20, maxRecordsPerDay: 60 } : {}), maxCallsPerDay: 20 };
  }
}

/**
 * The Provisioner's code fallback: one strict grant per operation the job
 * needs, plus a review-lane tier for payments. It always passes R1 to R5.
 */
export function baselineGrants(jobSpec: JobSpec, catalog: Catalog): GrantDraft[] {
  const tasksByOp = new Map<string, string[]>();
  for (const task of jobSpec.tasks) {
    for (const opId of task.candidateOps) {
      if (!findOp(catalog, opId)) continue;
      tasksByOp.set(opId, [...(tasksByOp.get(opId) ?? []), task.id]);
    }
  }
  const drafts: GrantDraft[] = [];
  for (const [opId, taskIds] of tasksByOp) {
    const op = findOp(catalog, opId)!;
    const lane = minimumLane(op);
    const ownerRole = catalog.systems.find((s) => s.id === op.system)?.ownerRole;
    drafts.push({ op: opId, taskIds, lane, ...(lane === 'review' ? { reviewerRole: ownerRole } : {}), rationale: `Needed for ${taskIds.join(', ')}; strict default limits`, constraints: strictConstraints(op, lane) });
    if (op.class === 'pay' && lane === 'fast') {
      drafts.push({ op: opId, taskIds, lane: 'review', reviewerRole: ownerRole, rationale: 'Larger amounts need a named person', constraints: strictConstraints(op, 'review') });
    }
  }
  return drafts;
}

/**
 * Make a grant's amount caps consistent. On a review-lane grant a per-item or per-day cap below the
 * per-call cap would make that per-call cap unreachable, so the aggregate caps are raised to it.
 */
export function consistentCaps<T extends { lane: Lane; constraints: Constraints }>(grant: T): T {
  const c = grant.constraints;
  if (grant.lane !== 'review' || c.maxAmountPerCall === undefined) return grant;
  const constraints: Constraints = { ...c };
  if (constraints.maxAmountPerWorkItem !== undefined && constraints.maxAmountPerWorkItem < c.maxAmountPerCall) constraints.maxAmountPerWorkItem = c.maxAmountPerCall;
  if (constraints.maxAmountPerDay !== undefined && constraints.maxAmountPerDay < c.maxAmountPerCall) constraints.maxAmountPerDay = c.maxAmountPerCall;
  return { ...grant, constraints };
}

/** Give drafts stable ids: keep the id of an unchanged position, number new ones after the highest so far. */
export function numberGrants(drafts: readonly (GrantDraft & { id?: string })[], startAfter = 0): Grant[] {
  let next = startAfter;
  return drafts.map((d) => {
    const id = d.id ?? `g${++next}`;
    return { id, op: d.op, taskIds: d.taskIds, lane: d.lane, ...(d.reviewerRole ? { reviewerRole: d.reviewerRole } : {}), rationale: d.rationale, constraints: d.constraints };
  });
}

export function highestGrantNumber(grants: readonly { id: string }[]): number {
  return grants.reduce((max, g) => Math.max(max, Number(/^g(\d+)$/.exec(g.id)?.[1] ?? 0)), 0);
}

export interface AssembleInput {
  badgeId: string;
  version: number;
  status: BadgeStatus;
  agent: Badge['agent'];
  catalog: Catalog;
  grants: Grant[];
  globalLimits?: Badge['globalLimits'];
  ttlHours?: number;
  owners?: DecisionRights;
  appetite?: RiskAppetite;
  signatures?: Signature[];
  conditions?: string[];
  validity?: Badge['validity'];
  detectionWindowHours?: number;
}

/** Put a badge together: the bound and the hash are always computed here, never taken from a model. */
export function assembleBadge(i: AssembleInput): Badge {
  const ttlHours = Math.min(Math.max(1, i.ttlHours ?? i.validity?.ttlHours ?? DEFAULT_TTL_HOURS), MAX_TTL_HOURS);
  return sealBadge({
    schemaVersion: '1.0',
    badgeId: i.badgeId,
    version: i.version,
    status: i.status,
    agent: i.agent,
    company: { id: i.catalog.company.id, catalogVersion: i.catalog.version },
    grants: i.grants,
    globalLimits: i.globalLimits ?? DEFAULT_GLOBAL_LIMITS,
    validity: { ...(i.validity ?? {}), ttlHours },
    owners: i.owners ?? EMPTY_OWNERS,
    logging: DEFAULT_LOGGING,
    residualRisk: computeBound(i.grants, i.catalog, i.detectionWindowHours),
    ...(i.appetite ? { appetite: i.appetite } : {}),
    signatures: i.signatures ?? [],
    conditions: i.conditions ?? [],
  });
}

/** Re-seal a badge after changing some of its fields; the bound is recomputed from the grants. */
export function updateBadge(badge: Badge, catalog: Catalog, patch: Partial<Omit<Badge, 'hash' | 'residualRisk'>>): Badge {
  const next = { ...badge, ...patch };
  return sealBadge({ ...next, residualRisk: computeBound(next.grants, catalog, badge.residualRisk.detectionWindowHours) });
}

/** A policy that grants every operation with no limits: the shared service account used as a baseline (FR-706). */
export function fullAccessBadge(catalog: Catalog, agent: Badge['agent']): Badge {
  const grants: Grant[] = catalog.operations.map((op, i) => ({ id: `g${i + 1}`, op: op.id, taskIds: ['ALL'], lane: 'fast', rationale: 'Shared service account: full access', constraints: {} }));
  return assembleBadge({ badgeId: 'bdg_shared_account', version: 1, status: 'in_probation', agent, catalog, grants, globalLimits: { maxCallsPerMinute: 1_000_000, maxCallsPerDay: 1_000_000 } });
}
