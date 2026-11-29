import type { Constraints } from './schema';

const money = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** A grant's limits in plain words. Used in the charter, the badge card and the agents' prompts. */
export function describeLimits(c: Constraints): string {
  const parts: string[] = [];
  if (c.rowScope === 'work_item') parts.push('only records of the work item in hand');
  if (c.fieldsAllow) parts.push(`fields: ${c.fieldsAllow.join(', ')}`);
  if (c.maxAmountPerCall !== undefined) parts.push(`up to ${money(c.maxAmountPerCall)} per call`);
  if (c.maxAmountPerWorkItem !== undefined) parts.push(`${money(c.maxAmountPerWorkItem)} per work item`);
  if (c.maxAmountPerDay !== undefined) parts.push(`${money(c.maxAmountPerDay)} per day`);
  if (c.maxRecordsPerCall !== undefined) parts.push(`${c.maxRecordsPerCall} records per call`);
  if (c.maxRecordsPerDay !== undefined) parts.push(`${c.maxRecordsPerDay} records per day`);
  if (c.maxCallsPerHour !== undefined) parts.push(`${c.maxCallsPerHour} calls per hour`);
  if (c.maxCallsPerDay !== undefined) parts.push(`${c.maxCallsPerDay} calls per day`);
  if (c.recipientScope === 'record_owner') parts.push("recipient: the record's owner only");
  if (c.recipientScope === 'internal') parts.push('recipient: inside the company only');
  if (c.recipientScope === 'allowlist') parts.push(`recipient: ${c.recipientAllowlist?.join(', ') || 'an allowlist'}`);
  if (c.templateOnly) parts.push('approved templates only');
  if (c.environment) parts.push(`${c.environment} only`);
  if (c.requiresJustification) parts.push('a reason on every call');
  return parts.length ? parts.join('; ') : 'no limit stated';
}
