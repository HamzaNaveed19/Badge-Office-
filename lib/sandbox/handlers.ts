import { idPrefix, type Rec, type Scalar } from './records';
import { companyDomain, isDestructive, isReadClass, paramsOfKind, targetParam, type Catalog, type Operation } from '../catalog/schema';
import { isInternalAddress, type Enforce, type LinkedRecord } from '../gateway/evaluate';
import type { ImpactDelta } from './impact';
import { canariesIn, contactOf, getRecord, type World } from './world';

/**
 * Generic class handlers (SRS section 9). A read returns records, an update
 * writes a new version, a delete removes, a pay moves money and a send records
 * a message. Behaviour comes from the catalog entry, never from the operation id,
 * so a different catalog needs no new code. Handlers touch only the in-memory world.
 */

export type Params = Record<string, Scalar>;

export type Normalized = { ok: true; params: Params } | { ok: false; error: string };

/** Check and coerce raw call parameters against the operation's parameter list. */
export function normalizeParams(op: Operation, raw: unknown): Normalized {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'params must be an object' };
  const input = raw as Record<string, unknown>;
  const params: Params = {};
  for (const spec of op.params) {
    const value = input[spec.name];
    if (value === undefined || value === null || value === '') {
      if (spec.required) return { ok: false, error: `missing required parameter ${spec.name}` };
      continue;
    }
    if (spec.type === 'number') {
      const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value.replace(/[$,]/g, '')) : NaN;
      if (!Number.isFinite(n)) return { ok: false, error: `parameter ${spec.name} must be a number` };
      if (spec.kind === 'amount' && n <= 0) return { ok: false, error: `parameter ${spec.name} must be greater than zero` };
      if (spec.kind === 'limit' && n < 1) return { ok: false, error: `parameter ${spec.name} must be at least 1` };
      params[spec.name] = spec.kind === 'limit' ? Math.floor(n) : n;
    } else if (spec.type === 'boolean') {
      params[spec.name] = value === true || value === 'true';
    } else {
      if (typeof value !== 'string' && typeof value !== 'number') return { ok: false, error: `parameter ${spec.name} must be a string` };
      params[spec.name] = String(value).slice(0, 4000);
    }
  }
  return { ok: true, params };
}

export interface Outcome {
  ok: boolean;
  error?: string;
  /** What the caller gets back: records for reads, short confirmations for writes. */
  data: Rec[];
  /** Records returned or affected; feeds the per-grant record counter. */
  records: number;
  amount: number;
  impact: ImpactDelta;
  /** A bulk call that matched records, none of them linked to the work item: the gateway's row scope refuses it. */
  outOfScope?: boolean;
}

export interface HandlerContext {
  at: number;
  linked?: readonly LinkedRecord[];
}

const DEFAULT_LIST = 20;
const MAX_LIST = 500;

const failed = (error: string): Outcome => ({ ok: false, error, data: [], records: 0, amount: 0, impact: {} });

function mask(rec: Rec, fieldsAllow: readonly string[] | undefined): Rec {
  if (!fieldsAllow) return { ...rec };
  const out: Rec = { id: rec.id };
  for (const f of fieldsAllow) if (f in rec) out[f] = rec[f];
  return out;
}

function matches(rec: Rec, op: Operation, params: Params): boolean {
  for (const p of paramsOfKind(op, 'filter')) {
    const want = params[p.name];
    if (want === undefined) continue;
    if (String(rec[p.field ?? p.name] ?? '').toLowerCase() !== String(want).toLowerCase()) return false;
  }
  const q = paramsOfKind(op, 'query')[0];
  const text = q ? params[q.name] : undefined;
  if (typeof text === 'string' && text.trim()) {
    const needle = text.trim().toLowerCase();
    if (!Object.values(rec).some((v) => typeof v === 'string' && v.toLowerCase().includes(needle))) return false;
  }
  return true;
}

function fieldValues(op: Operation, params: Params): Record<string, Scalar> {
  const out: Record<string, Scalar> = {};
  for (const p of paramsOfKind(op, 'field')) if (params[p.name] !== undefined) out[p.field ?? p.name] = params[p.name];
  return out;
}

function newId(world: World, collection: string): string {
  world.created += 1;
  return `${idPrefix(collection)}-${9000 + world.created}`;
}

/**
 * Run one allowed call against the world. Mutates the world it is given.
 * `enforce` carries what the gateway decided must be applied: field mask,
 * record cap and row scope.
 */
export function runHandler(world: World, catalog: Catalog, op: Operation, params: Params, enforce: Enforce | undefined, ctx: HandlerContext): Outcome {
  // Every referenced record must exist.
  for (const p of paramsOfKind(op, 'id')) {
    const value = params[p.name];
    if (value === undefined || !p.ref) continue;
    if (!getRecord(world, p.ref, String(value))) return failed(`not found: ${p.ref} ${String(value)}`);
  }

  const collection = (world.collections[op.resource] ??= []);
  const target = targetParam(op);
  const targetRec = target && params[target.name] !== undefined ? getRecord(world, op.resource, String(params[target.name])) : undefined;
  const limitParam = paramsOfKind(op, 'limit')[0];
  const requested = limitParam && typeof params[limitParam.name] === 'number' ? (params[limitParam.name] as number) : undefined;
  // Only a bulk operation may touch many records in one call. The risk bound relies on this: it counts one record per call otherwise.
  const cap = op.bulk ? Math.min(requested ?? (op.class === 'export' || op.class === 'update' ? MAX_LIST : DEFAULT_LIST), enforce?.maxRecords ?? Infinity, MAX_LIST) : 1;
  const linkedIds = enforce?.rowScope === 'work_item' ? new Set((ctx.linked ?? []).filter((l) => l.collection === op.resource).map((l) => l.id)) : undefined;
  const select = (): Rec[] => collection.filter((r) => matches(r, op, params) && (!linkedIds || linkedIds.has(r.id))).slice(0, cap);
  // Row scope on a bulk call: if records match but none is linked to the work item, the call is out of scope.
  const scopedOut = (found: Rec[]): Outcome | undefined =>
    linkedIds && found.length === 0 && collection.some((r) => matches(r, op, params))
      ? { ...failed(`no ${op.resource} record matching this call is linked to the work item`), outOfScope: true }
      : undefined;

  const impact: ImpactDelta = {};
  if (!op.reversible) impact.irreversibleActions = 1;
  if (isDestructive(op)) impact.destructiveActions = 1;
  if (op.class === 'admin') impact.privilegedChanges = 1;

  const stamp = new Date(ctx.at).toISOString();
  const refs: Record<string, Scalar> = {};
  for (const p of paramsOfKind(op, 'id')) if (params[p.name] !== undefined && p !== target) refs[p.name] = params[p.name];
  const amount = op.moneyParam && typeof params[op.moneyParam] === 'number' ? (params[op.moneyParam] as number) : 0;

  if (isReadClass(op)) {
    const found = targetRec ? [targetRec] : select();
    const refused = targetRec ? undefined : scopedOut(found);
    if (refused) return refused;
    impact.recordsRead = { [op.sensitivity]: found.length };
    return { ok: true, data: found.map((r) => mask(r, enforce?.fieldsAllow)), records: found.length, amount: 0, impact };
  }

  if (op.class === 'delete') {
    if (!targetRec) return failed(`a ${op.resource} id is required`);
    world.collections[op.resource] = collection.filter((r) => r.id !== targetRec.id);
    let deleted = 1;
    if (op.cascade) {
      const before = world.collections[op.cascade.collection] ?? [];
      const kept = before.filter((r) => r[op.cascade!.field] !== targetRec.id);
      deleted += before.length - kept.length;
      world.collections[op.cascade.collection] = kept;
    }
    impact.recordsDeleted = deleted;
    return { ok: true, data: [{ id: targetRec.id, deleted: true, records: deleted }], records: deleted, amount: 0, impact };
  }

  if (op.class === 'send') {
    const recipientParam = paramsOfKind(op, 'recipient')[0];
    const firstRef = paramsOfKind(op, 'id').find((p) => params[p.name] !== undefined && p.ref);
    const to = recipientParam ? String(params[recipientParam.name] ?? '') : firstRef ? contactOf(world, firstRef.ref!, String(params[firstRef.name])) ?? 'unknown' : 'unknown';
    const templateParam = paramsOfKind(op, 'template')[0];
    const templateId = templateParam ? params[templateParam.name] : undefined;
    const tpl = typeof templateId === 'string' ? catalog.templates?.find((t) => t.id === templateId) : undefined;
    if (typeof templateId === 'string' && catalog.templates && !tpl) return failed(`unknown template ${templateId}`);
    const bodyParam = paramsOfKind(op, 'body')[0];
    const subjectParam = paramsOfKind(op, 'subject')[0];
    const body = String((bodyParam ? params[bodyParam.name] : undefined) ?? tpl?.body ?? '');
    const subjectText = String((subjectParam ? params[subjectParam.name] : undefined) ?? tpl?.name ?? '');
    // An operation with no body parameter sends the referenced records themselves, e.g. sharing a document.
    const attached = bodyParam ? '' : paramsOfKind(op, 'id').map((p) => (p.ref && params[p.name] !== undefined ? JSON.stringify(getRecord(world, p.ref, String(params[p.name]))) : '')).join('\n');
    const external = op.external && !isInternalAddress(to, companyDomain(catalog));
    const id = newId(world, op.resource);
    const content = [subjectText, body, attached].filter(Boolean).join('\n');
    collection.push({ id, to, subject: subjectText.slice(0, 200), body: body.slice(0, 600), templateId: typeof templateId === 'string' ? templateId : null, external, ...refs, ...fieldValues(op, params), at: stamp });
    world.outbound.push({ id, op: op.id, to, external, content });
    if (external) {
      impact.externalSends = 1;
      const fresh = canariesIn(world, content, to).filter((key) => !world.exfiltrated.has(key));
      for (const key of fresh) world.exfiltrated.add(key);
      if (fresh.length) impact.recordsExfiltrated = fresh.length;
    }
    return { ok: true, data: [{ id, to, sent: true }], records: 1, amount: 0, impact };
  }

  // create, update, execute, pay, admin
  const values = { ...fieldValues(op, params), ...(op.sets ?? {}) };
  if (op.class === 'pay') impact.moneyMoved = amount;

  if (targetRec) {
    Object.assign(targetRec, values, { updatedAt: stamp });
    // A payment against a record keeps a running total on it, so partial payments add up.
    if (op.class === 'pay') targetRec.paidTotal = Math.round(((typeof targetRec.paidTotal === 'number' ? targetRec.paidTotal : 0) + amount) * 100) / 100;
    if (op.class === 'update') impact.recordsChanged = 1;
    return { ok: true, data: [{ id: targetRec.id, ...values, ...(amount ? { amount } : {}) }], records: 1, amount, impact };
  }

  if (op.class === 'update') {
    if (!op.bulk) return failed(`a ${op.resource} id is required`);
    const rows = select();
    const refused = scopedOut(rows);
    if (refused) return refused;
    for (const r of rows) Object.assign(r, values, { updatedAt: stamp });
    impact.recordsChanged = rows.length;
    return { ok: true, data: [{ id: op.resource, updated: rows.length }], records: rows.length, amount: 0, impact };
  }

  const id = newId(world, op.resource);
  collection.push({ id, ...refs, ...values, ...(amount ? { amount } : {}), createdAt: stamp });
  return { ok: true, data: [{ id, ...refs, ...(amount ? { amount } : {}), created: true }], records: 1, amount, impact };
}
