import { CONSTRAINT_KEYS, type Badge, type Grant, type RiskBound } from './schema';

/** Diff between two badge versions, with a reason per change (F-08, FR-204). */

export interface FieldChange {
  field: string;
  from: unknown;
  to: unknown;
}

export interface GrantChange {
  kind: 'added' | 'removed' | 'changed';
  grantId: string;
  op: string;
  fields: FieldChange[];
  reason?: string;
}

export interface BadgeDiff {
  fromVersion: number;
  toVersion: number;
  changes: GrantChange[];
  bound: { from: RiskBound; to: RiskBound };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

function grantFields(prev: Grant, next: Grant): FieldChange[] {
  const out: FieldChange[] = [];
  if (prev.lane !== next.lane) out.push({ field: 'lane', from: prev.lane, to: next.lane });
  if (!same(prev.reviewerRole, next.reviewerRole)) out.push({ field: 'reviewerRole', from: prev.reviewerRole, to: next.reviewerRole });
  if (!same(prev.taskIds, next.taskIds)) out.push({ field: 'taskIds', from: prev.taskIds, to: next.taskIds });
  for (const key of CONSTRAINT_KEYS) {
    if (!same(prev.constraints[key], next.constraints[key])) out.push({ field: key, from: prev.constraints[key], to: next.constraints[key] });
  }
  return out;
}

export function diffBadges(prev: Badge, next: Badge, reasons: Record<string, string> = {}): BadgeDiff {
  const changes: GrantChange[] = [];
  const before = new Map(prev.grants.map((g) => [g.id, g]));
  const after = new Map(next.grants.map((g) => [g.id, g]));
  for (const g of next.grants) {
    const old = before.get(g.id);
    if (!old) {
      changes.push({ kind: 'added', grantId: g.id, op: g.op, fields: [], reason: reasons[g.id] });
      continue;
    }
    const fields = grantFields(old, g);
    if (fields.length) changes.push({ kind: 'changed', grantId: g.id, op: g.op, fields, reason: reasons[g.id] });
  }
  for (const g of prev.grants) {
    if (!after.has(g.id)) changes.push({ kind: 'removed', grantId: g.id, op: g.op, fields: [], reason: reasons[g.id] });
  }
  if (!same(prev.globalLimits, next.globalLimits)) {
    const fields: FieldChange[] = [];
    for (const key of ['maxCallsPerMinute', 'maxCallsPerDay'] as const) {
      if (prev.globalLimits[key] !== next.globalLimits[key]) fields.push({ field: key, from: prev.globalLimits[key], to: next.globalLimits[key] });
    }
    changes.push({ kind: 'changed', grantId: 'global', op: 'global limits', fields, reason: reasons.global });
  }
  return { fromVersion: prev.version, toVersion: next.version, changes, bound: { from: prev.residualRisk, to: next.residualRisk } };
}

export function describeChange(change: GrantChange): string {
  if (change.kind === 'added') return `Added ${change.op}`;
  if (change.kind === 'removed') return `Removed ${change.op}`;
  const parts = change.fields.map((f) => `${f.field}: ${f.from === undefined ? 'none' : JSON.stringify(f.from)} → ${f.to === undefined ? 'none' : JSON.stringify(f.to)}`);
  return `${change.op}: ${parts.join('; ')}`;
}
