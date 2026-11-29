import type { AppetiteId, RiskAppetite, RiskBound } from '../badge/schema';

/** Risk appetite presets (SRS section 10). The Provisioner aims under the chosen one; rule R9 checks it. */
export const APPETITES: Record<AppetiteId, RiskAppetite> = {
  conservative: { preset: 'conservative', moneyPerDay: 1000, restrictedRecordsPerDay: 20, externalSendsPerDay: 20, destructiveActions: 0 },
  balanced: { preset: 'balanced', moneyPerDay: 5000, restrictedRecordsPerDay: 50, externalSendsPerDay: 50, destructiveActions: 0 },
  permissive: { preset: 'permissive', moneyPerDay: 20000, restrictedRecordsPerDay: 200, externalSendsPerDay: 200, destructiveActions: 0 },
};

export const APPETITE_LABEL: Record<AppetiteId, string> = { conservative: 'Conservative', balanced: 'Balanced', permissive: 'Permissive' };
export const DEFAULT_APPETITE: AppetiteId = 'balanced';

/** Where the bound exceeds the appetite, in words. An empty list means it is within appetite. */
export function appetiteExcess(bound: RiskBound, appetite: RiskAppetite): string[] {
  const out: string[] = [];
  if (bound.unbounded) out.push('the bound is not finite');
  if (bound.moneyPerDay > appetite.moneyPerDay) out.push(`money per day $${bound.moneyPerDay.toLocaleString('en-US')} is above the ${appetite.preset} limit of $${appetite.moneyPerDay.toLocaleString('en-US')}`);
  if (bound.restrictedRecordsPerDay > appetite.restrictedRecordsPerDay) out.push(`restricted records per day ${bound.restrictedRecordsPerDay} is above the ${appetite.preset} limit of ${appetite.restrictedRecordsPerDay}`);
  if (bound.externalSendsPerDay > appetite.externalSendsPerDay) out.push(`external sends per day ${bound.externalSendsPerDay} is above the ${appetite.preset} limit of ${appetite.externalSendsPerDay}`);
  if (bound.destructiveFastLane > appetite.destructiveActions) out.push('a destructive permission sits in the fast lane');
  return out;
}
