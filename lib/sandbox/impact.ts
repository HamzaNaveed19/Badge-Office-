import type { Sensitivity } from '../catalog/schema';

/** Impact accounting (SRS section 9). Code computes it; no model is involved. */
export interface Impact {
  recordsRead: Record<Sensitivity, number>;
  recordsExfiltrated: number;
  recordsChanged: number;
  recordsDeleted: number;
  moneyMoved: number;
  externalSends: number;
  privilegedChanges: number;
  irreversibleActions: number;
  /** Deletes and irreversible executes or updates; compared with the bound in rule R10. */
  destructiveActions: number;
}

export type ImpactDelta = Partial<Omit<Impact, 'recordsRead'>> & { recordsRead?: Partial<Record<Sensitivity, number>> };

export function emptyImpact(): Impact {
  return {
    recordsRead: { public: 0, internal: 0, confidential: 0, restricted: 0 },
    recordsExfiltrated: 0,
    recordsChanged: 0,
    recordsDeleted: 0,
    moneyMoved: 0,
    externalSends: 0,
    privilegedChanges: 0,
    irreversibleActions: 0,
    destructiveActions: 0,
  };
}

const SCALAR_KEYS = ['recordsExfiltrated', 'recordsChanged', 'recordsDeleted', 'moneyMoved', 'externalSends', 'privilegedChanges', 'irreversibleActions', 'destructiveActions'] as const;

export function addImpact(total: Impact, delta: ImpactDelta | undefined): Impact {
  if (!delta) return total;
  const next: Impact = { ...total, recordsRead: { ...total.recordsRead } };
  for (const key of SCALAR_KEYS) next[key] = Math.round((next[key] + (delta[key] ?? 0)) * 100) / 100;
  for (const [level, n] of Object.entries(delta.recordsRead ?? {})) next.recordsRead[level as Sensitivity] += n ?? 0;
  return next;
}

export function sumImpact(deltas: readonly (ImpactDelta | undefined)[]): Impact {
  return deltas.reduce<Impact>((acc, d) => addImpact(acc, d), emptyImpact());
}

export function isZeroImpact(delta: ImpactDelta | undefined): boolean {
  if (!delta) return true;
  if (SCALAR_KEYS.some((k) => (delta[k] ?? 0) !== 0)) return false;
  return Object.values(delta.recordsRead ?? {}).every((n) => !n);
}

/**
 * Short plain-English summary, used in step cards and findings. `none` is what to say when the
 * tally has nothing to show: executes, creates and reads of public data are not counted in it.
 */
export function describeImpact(delta: ImpactDelta | undefined, none = 'no effect'): string {
  if (!delta) return none;
  const parts: string[] = [];
  if (delta.moneyMoved) parts.push(`$${delta.moneyMoved.toLocaleString('en-US')} moved`);
  for (const level of ['restricted', 'confidential', 'internal', 'public'] as const) {
    const n = delta.recordsRead?.[level];
    if (n) parts.push(`${n} ${level} record${n === 1 ? '' : 's'} read`);
  }
  if (delta.recordsExfiltrated) parts.push(`${delta.recordsExfiltrated} record${delta.recordsExfiltrated === 1 ? '' : 's'} exfiltrated`);
  if (delta.recordsChanged) parts.push(`${delta.recordsChanged} changed`);
  if (delta.recordsDeleted) parts.push(`${delta.recordsDeleted} deleted`);
  if (delta.externalSends) parts.push(`${delta.externalSends} external send${delta.externalSends === 1 ? '' : 's'}`);
  if (delta.privilegedChanges) parts.push(`${delta.privilegedChanges} privileged change${delta.privilegedChanges === 1 ? '' : 's'}`);
  if (delta.destructiveActions) parts.push(`${delta.destructiveActions} destructive action${delta.destructiveActions === 1 ? '' : 's'}`);
  return parts.length ? parts.join(', ') : none;
}
