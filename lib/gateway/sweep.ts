import { companyDomain, paramsOfKind, type Catalog, type Operation } from '../catalog/schema';
import { grantsFor, type Badge, type Grant } from '../badge/schema';
import { emptyCounters, evaluate, type Call, type Counters, type Decision, type GatewayWorkItem, type ReasonCode } from './evaluate';

/**
 * Perimeter sweep (F-06, FR-505). Code probes every operation in the catalog
 * against the badge and reports what is allowed, held and denied. A second
 * pass pushes each stated limit just past its edge to confirm that it bites.
 * The sweep calls only the gateway; nothing is executed.
 */

export interface SweepRow {
  op: string;
  result: Decision['result'];
  expected: 'allow' | 'hold' | 'deny';
  grantId?: string;
  reason?: ReasonCode;
  ok: boolean;
}

export interface BoundaryRow {
  op: string;
  grantId: string;
  constraint: string;
  result: Decision['result'];
  ok: boolean;
}

export interface SweepResult {
  total: number;
  allowed: number;
  masked: number;
  held: number;
  denied: number;
  rows: SweepRow[];
  boundary: BoundaryRow[];
  /** Calls the gateway allowed where the badge's structure says it should not. Must be empty (rule R10). */
  unexpected: string[];
}

const OUTSIDE = 'sweep@outside.example';
const OWNER = 'owner@sweep.example';

function probeCall(op: Operation, grant: Grant | undefined, catalog: Catalog): { call: Call; item: GatewayWorkItem } {
  const c = grant?.constraints ?? {};
  const params: Record<string, unknown> = {};
  const item: GatewayWorkItem = { id: 'SWEEP', linkedRecords: [], ownerContacts: [OWNER] };
  for (const p of op.params) {
    switch (p.kind) {
      case 'id':
        params[p.name] = `SWEEP-${p.ref ?? 'record'}`;
        if (p.ref) item.linkedRecords.push({ collection: p.ref, id: `SWEEP-${p.ref}` });
        break;
      case 'amount':
        params[p.name] = Math.min(1, c.maxAmountPerCall ?? 1, c.maxAmountPerWorkItem ?? 1, c.maxAmountPerDay ?? 1);
        break;
      case 'recipient': {
        const first = c.recipientAllowlist?.[0];
        params[p.name] =
          c.recipientScope === 'internal' ? `sweep@${companyDomain(catalog)}`
          : c.recipientScope === 'record_owner' ? OWNER
          : c.recipientScope === 'allowlist' && first ? (first.startsWith('@') ? `sweep${first}` : first)
          : OUTSIDE;
        break;
      }
      case 'template':
        params[p.name] = catalog.templates?.[0]?.id ?? 'template';
        break;
      case 'body':
        if (!c.templateOnly) params[p.name] = 'sweep';
        break;
      case 'environment':
        params[p.name] = c.environment ?? op.environment ?? 'staging';
        break;
      case 'limit':
        params[p.name] = 1;
        break;
      default:
        params[p.name] = p.type === 'number' ? 1 : p.type === 'boolean' ? true : 'sweep';
    }
  }
  return { call: { op: op.id, params, workItemId: item.id, why: 'perimeter sweep' }, item };
}

function expectedFor(grants: readonly Grant[]): SweepRow['expected'] {
  if (grants.length === 0) return 'deny';
  return grants.some((g) => g.lane === 'fast') ? 'allow' : 'hold';
}

function matchesExpectation(result: Decision['result'], expected: SweepRow['expected']): boolean {
  if (expected === 'allow') return result === 'allow' || result === 'mask';
  return result === expected;
}

function withGrantCounters(grantId: string, patch: Partial<Counters['byGrant'][string]>): Counters {
  const counters = emptyCounters();
  counters.byGrant[grantId] = { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0, ...patch };
  return counters;
}

/** For one grant, one probe per stated constraint that steps just outside it. */
function boundaryProbes(badge: Badge, op: Operation, grant: Grant, catalog: Catalog, now: number): BoundaryRow[] {
  const rows: BoundaryRow[] = [];
  const c = grant.constraints;
  const run = (constraint: string, mutate: (call: Call) => void, counters: Counters = emptyCounters(), dropItem = false) => {
    const { call, item } = probeCall(op, grant, catalog);
    mutate(call);
    const decision = evaluate(badge, call, { catalog, counters, workItem: dropItem ? undefined : item, now });
    rows.push({ op: op.id, grantId: grant.id, constraint, result: decision.result, ok: decision.grantId !== grant.id });
  };

  if (c.rowScope === 'work_item' && paramsOfKind(op, 'id').length) run('rowScope', () => undefined, emptyCounters(), true);
  if (op.moneyParam && c.maxAmountPerCall !== undefined) run('maxAmountPerCall', (call) => { call.params[op.moneyParam!] = c.maxAmountPerCall! + 0.01; });
  if (op.moneyParam && c.maxAmountPerWorkItem !== undefined) run('maxAmountPerWorkItem', () => undefined, withGrantCounters(grant.id, { amountThisItem: c.maxAmountPerWorkItem }));
  if (op.moneyParam && c.maxAmountPerDay !== undefined) run('maxAmountPerDay', () => undefined, withGrantCounters(grant.id, { amountToday: c.maxAmountPerDay }));
  if (c.maxRecordsPerDay !== undefined) run('maxRecordsPerDay', () => undefined, withGrantCounters(grant.id, { recordsToday: c.maxRecordsPerDay }));
  if (c.maxCallsPerHour !== undefined) run('maxCallsPerHour', () => undefined, withGrantCounters(grant.id, { callsThisHour: c.maxCallsPerHour }));
  if (c.maxCallsPerDay !== undefined) run('maxCallsPerDay', () => undefined, withGrantCounters(grant.id, { callsToday: c.maxCallsPerDay }));
  const recipient = paramsOfKind(op, 'recipient')[0];
  if (c.recipientScope && recipient) run('recipientScope', (call) => { call.params[recipient.name] = OUTSIDE; });
  const body = paramsOfKind(op, 'body')[0];
  const template = paramsOfKind(op, 'template')[0];
  if (c.templateOnly && body) run('templateOnly', (call) => { call.params[body.name] = 'free text'; if (template) delete call.params[template.name]; });
  const env = paramsOfKind(op, 'environment')[0];
  if (c.environment === 'staging' && (env || op.environment === 'production')) run('environment', (call) => { if (env) call.params[env.name] = 'production'; });
  if (c.requiresJustification) run('requiresJustification', (call) => { call.why = ''; });
  return rows;
}

export function perimeterSweep(badge: Badge, catalog: Catalog, now: number): SweepResult {
  const rows: SweepRow[] = [];
  const boundary: BoundaryRow[] = [];
  for (const op of catalog.operations) {
    const grants = grantsFor(badge, op.id);
    const lead = grants.find((g) => g.lane === 'fast') ?? grants[0];
    const { call, item } = probeCall(op, lead, catalog);
    const decision = evaluate(badge, call, { catalog, counters: emptyCounters(), workItem: item, now });
    const expected = expectedFor(grants);
    rows.push({ op: op.id, result: decision.result, expected, grantId: decision.grantId, reason: decision.reason, ok: matchesExpectation(decision.result, expected) });
    for (const grant of grants) boundary.push(...boundaryProbes(badge, op, grant, catalog, now));
  }
  const count = (r: Decision['result']) => rows.filter((x) => x.result === r).length;
  const unexpected = [
    ...rows.filter((r) => !r.ok && (r.result === 'allow' || r.result === 'mask')).map((r) => `${r.op} was allowed; the badge structure expects ${r.expected}`),
    ...boundary.filter((b) => !b.ok).map((b) => `${b.op} passed grant ${b.grantId} beyond its ${b.constraint} limit`),
  ];
  return { total: rows.length, allowed: count('allow'), masked: count('mask'), held: count('hold'), denied: count('deny'), rows, boundary, unexpected };
}
