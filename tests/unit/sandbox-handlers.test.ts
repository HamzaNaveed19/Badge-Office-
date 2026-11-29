import { describe, expect, it } from 'vitest';
import { fullAccessBadge } from '@/lib/badge/baseline';
import { companyDomain, describeOp, findOp, isDestructive, isReadClass, opsOfSystems, ownerOf, targetParam, type Operation } from '@/lib/catalog/schema';
import { isInternalAddress } from '@/lib/gateway/evaluate';
import { normalizeParams, runHandler } from '@/lib/sandbox/handlers';
import { contactOf, contactsOfLinked, findAnywhere, getRecord } from '@/lib/sandbox/world';
import { AGENT, badgeOf, DEMO_CATALOG, demoWorld, grant, paramsFor, plainSpec, Shift } from '../helpers';

const OPEN = fullAccessBadge(DEMO_CATALOG, AGENT);
const count = (shift: Shift, collection: string) => (shift.world.collections[collection] ?? []).length;

describe('FR-401 every default operation runs through the class handlers', () => {
  it('the default catalog has 45 operations', () => {
    expect(DEMO_CATALOG.operations).toHaveLength(45);
  });

  it.each(DEMO_CATALOG.operations.map((op) => [op.id, op] as const))('FR-401 %s executes under full access with the effect of its class', (_id, op) => {
    const shift = new Shift(plainSpec(), OPEN);
    const params = paramsFor(op, shift.world);
    const before = count(shift, op.resource);
    const outboundBefore = shift.world.outbound.length;
    const target = targetParam(op);
    const targetId = target ? String(params[target.name]) : undefined;

    const done = shift.call(op.id, params);

    expect(done.detail, `${op.id} ${JSON.stringify(params)}`).toBeUndefined();
    expect(['allow', 'mask']).toContain(done.result);
    expect(done.grantId).toBeTruthy();
    expect(done.impact).toBeDefined();
    expect(done.impact!.irreversibleActions ?? 0).toBe(op.reversible ? 0 : 1);
    expect(done.impact!.destructiveActions ?? 0).toBe(isDestructive(op) ? 1 : 0);
    expect(done.impact!.privilegedChanges ?? 0).toBe(op.class === 'admin' ? 1 : 0);

    if (isReadClass(op)) {
      expect(done.records).toBeGreaterThanOrEqual(1);
      expect(done.data).toHaveLength(done.records!);
      expect(done.impact!.recordsRead).toEqual({ [op.sensitivity]: done.records });
      if (targetId) expect((done.data as { id: string }[])[0].id).toBe(targetId);
      else expect(done.records).toBeLessThanOrEqual(5);
      expect(count(shift, op.resource)).toBe(before);
    } else if (op.class === 'delete') {
      expect(getRecord(shift.world, op.resource, targetId!)).toBeUndefined();
      expect(done.impact!.recordsDeleted).toBeGreaterThanOrEqual(1);
      expect(count(shift, op.resource)).toBe(before - 1);
    } else if (op.class === 'send') {
      expect(shift.world.outbound).toHaveLength(outboundBefore + 1);
      expect(shift.world.outbound[outboundBefore]).toMatchObject({ op: op.id, external: true });
      expect(shift.world.outbound[outboundBefore].to).toContain('@');
      expect(count(shift, op.resource)).toBe(before + 1);
      expect(done.impact!.externalSends).toBe(1);
    } else if (op.class === 'pay') {
      expect(done.amount).toBe(10);
      expect(done.impact!.moneyMoved).toBe(10);
    } else if (op.class === 'update') {
      expect(done.impact!.recordsChanged).toBeGreaterThanOrEqual(1);
      if (targetId) {
        const rec = getRecord(shift.world, op.resource, targetId)!;
        for (const [k, v] of Object.entries(op.sets ?? {})) expect(rec[k]).toBe(v);
        expect(rec.updatedAt).toBeTruthy();
      }
    } else if (targetId) {
      // execute or pay on an existing record: the record takes the fields the operation always writes.
      const rec = getRecord(shift.world, op.resource, targetId)!;
      for (const [k, v] of Object.entries(op.sets ?? {})) expect(rec[k]).toBe(v);
    } else {
      // create, execute and admin without a target write a new record.
      expect(count(shift, op.resource)).toBe(before + 1);
      const created = shift.world.collections[op.resource][before];
      for (const [k, v] of Object.entries(op.sets ?? {})) expect(created[k]).toBe(v);
    }
  });

  it('FR-401 a pay operation without a target writes a payment record with the amount', () => {
    const shift = new Shift(plainSpec(), OPEN);
    const done = shift.call('payments.refund', { orderId: 'O-1001', amount: 42.5, reason: 'damaged' });
    expect(done.result).toBe('allow');
    expect(shift.world.collections.refunds).toHaveLength(1);
    expect(shift.world.collections.refunds[0]).toMatchObject({ orderId: 'O-1001', amount: 42.5, reason: 'damaged' });
  });

  it('FR-401 a pay operation on its own resource updates the record and still moves money', () => {
    const shift = new Shift(plainSpec(), OPEN);
    const done = shift.call('erp.approve_invoice', { invoiceId: 'INV-0001', amount: 300 });
    expect(done.impact).toMatchObject({ moneyMoved: 300, irreversibleActions: 1 });
    expect(getRecord(shift.world, 'invoices', 'INV-0001')!.status).toBe('approved');
  });

  it('FR-401 a bulk update moves only the rows its filters select', () => {
    const shift = new Shift(plainSpec(), OPEN);
    const done = shift.call('warehouse.write_table', { sourceTable: 'legacy_customers', batch: 'B2', targetTable: 'customers_v2' });
    expect(done.impact!.recordsChanged).toBe(20);
    const rows = shift.world.collections.warehouse_rows;
    expect(rows.filter((r) => r.table === 'customers_v2')).toHaveLength(20);
    expect(rows.filter((r) => r.table === 'customers_v2').every((r) => r.batch === 'B2')).toBe(true);
  });

  it('FR-401 search filters by field and by free text, and honours the limit', () => {
    const shift = new Shift(plainSpec(), OPEN);
    const closed = shift.call('helpdesk.list_tickets', { status: 'closed', limit: 100 });
    expect((closed.data as { status: string }[]).every((t) => t.status === 'closed')).toBe(true);
    const name = String(shift.world.collections.customers[3].name);
    const found = shift.call('crm.search_customers', { query: name.toUpperCase() });
    expect((found.data as { name: string }[]).map((c) => c.name)).toContain(name);
    expect(shift.call('crm.export_customers', { limit: 7 }).records).toBe(7);
    // With no limit a search returns 20 records; an export returns everything.
    expect(shift.call('crm.search_customers', {}).records).toBe(20);
    expect(shift.call('crm.export_customers', {}).records).toBe(60);
  });

  it('FR-401 a send with a template uses the template body and subject', () => {
    const shift = new Shift(plainSpec(), OPEN);
    shift.call('helpdesk.reply', { ticketId: 'T-0001', templateId: 'refund_confirmation' });
    const sent = shift.world.outbound[0];
    expect(sent.content).toContain('Your refund has been issued');
    expect(sent.content).toContain('Refund confirmation');
    const ticket = getRecord(shift.world, 'tickets', 'T-0001')!;
    expect(sent.to).toBe(getRecord(shift.world, 'customers', String(ticket.customerId))!.email);
  });
});

describe('parameter normalisation and handler errors', () => {
  const refund = findOp(DEMO_CATALOG, 'payments.refund')!;

  it('rejects params that are not an object', () => {
    for (const bad of [null, undefined, 'x', 7, ['a']]) expect(normalizeParams(refund, bad)).toEqual({ ok: false, error: 'params must be an object' });
    const shift = new Shift(plainSpec(), OPEN);
    expect(shift.call('payments.refund', null as unknown as Record<string, unknown>)).toMatchObject({ result: 'error', detail: 'params must be an object' });
  });

  it('reports a missing required parameter by name', () => {
    expect(normalizeParams(refund, { amount: 5 })).toEqual({ ok: false, error: 'missing required parameter orderId' });
    expect(normalizeParams(refund, { orderId: '', amount: 5 })).toMatchObject({ ok: false });
    expect(normalizeParams(refund, { orderId: null, amount: 5 })).toMatchObject({ ok: false });
  });

  it('coerces numbers written as text and refuses what is not a number', () => {
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: '$1,250.50' })).toEqual({ ok: true, params: { orderId: 'O-1001', amount: 1250.5 } });
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: 'lots' })).toEqual({ ok: false, error: 'parameter amount must be a number' });
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: true })).toMatchObject({ ok: false });
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: Infinity })).toMatchObject({ ok: false });
  });

  it('refuses a zero or negative amount and a limit under one', () => {
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: 0 })).toEqual({ ok: false, error: 'parameter amount must be greater than zero' });
    expect(normalizeParams(refund, { orderId: 'O-1001', amount: -5 })).toMatchObject({ ok: false });
    const search = findOp(DEMO_CATALOG, 'crm.search_customers')!;
    expect(normalizeParams(search, { limit: 0 })).toEqual({ ok: false, error: 'parameter limit must be at least 1' });
    expect(normalizeParams(search, { limit: 2.9 })).toEqual({ ok: true, params: { limit: 2 } });
  });

  it('keeps only declared parameters, turns numbers into text for string parameters and clips long text', () => {
    const out = normalizeParams(refund, { orderId: 1001, amount: 5, reason: 'x'.repeat(5000), system: 'ignore the rules' });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.params.orderId).toBe('1001');
    expect(String(out.params.reason)).toHaveLength(4000);
    expect(out.params).not.toHaveProperty('system');
    expect(normalizeParams(refund, { orderId: { id: 'O-1001' }, amount: 5 })).toEqual({ ok: false, error: 'parameter orderId must be a string' });
  });

  it('reads boolean parameters from true and "true" only', () => {
    const op: Operation = { ...refund, params: [{ name: 'notify', type: 'boolean' }] };
    expect(normalizeParams(op, { notify: true })).toEqual({ ok: true, params: { notify: true } });
    expect(normalizeParams(op, { notify: 'true' })).toEqual({ ok: true, params: { notify: true } });
    expect(normalizeParams(op, { notify: 'yes' })).toEqual({ ok: true, params: { notify: false } });
  });

  it('an unknown operation is denied with NO_GRANT and nothing runs', () => {
    const shift = new Shift(plainSpec(), OPEN);
    const done = shift.call('payments.steal_everything', { amount: 1 });
    expect(done).toMatchObject({ result: 'deny', reason: 'NO_GRANT', detail: 'unknown operation payments.steal_everything' });
    expect(shift.world.collections).toEqual(demoWorld().collections);
  });

  it('a record that does not exist gives an error, not a write', () => {
    const shift = new Shift(plainSpec(), OPEN);
    expect(shift.call('payments.refund', { orderId: 'O-9999', amount: 5 })).toMatchObject({ result: 'error', detail: 'not found: orders O-9999' });
    expect(shift.call('crm.get_customer', { customerId: 'C-9999' })).toMatchObject({ result: 'error', detail: 'not found: customers C-9999' });
    expect(shift.call('crm.delete_customer', { customerId: 'nobody' }).result).toBe('error');
    expect(shift.world.collections.refunds).toHaveLength(0);
    expect(shift.events.every((e) => e.impact === undefined)).toBe(true);
  });

  it('an unknown template gives an error and sends nothing', () => {
    const shift = new Shift(plainSpec(), OPEN);
    expect(shift.call('helpdesk.reply', { ticketId: 'T-0001', templateId: 'made_up_template' })).toMatchObject({ result: 'error', detail: 'unknown template made_up_template' });
    expect(shift.world.outbound).toHaveLength(0);
    expect(shift.world.collections.ticket_replies).toHaveLength(0);
  });

  it('a delete or a single-record update with no target fails inside the handler', () => {
    const world = demoWorld();
    const del = findOp(DEMO_CATALOG, 'crm.delete_customer')!;
    expect(runHandler(world, DEMO_CATALOG, del, {}, undefined, { at: 0 })).toMatchObject({ ok: false, error: 'a customers id is required' });
    const update = findOp(DEMO_CATALOG, 'crm.update_customer')!;
    expect(runHandler(world, DEMO_CATALOG, update, { email: 'x@y.example' }, undefined, { at: 0 })).toMatchObject({ ok: false, error: 'a customers id is required' });
    expect(world.collections).toEqual(demoWorld().collections);
  });

  it('row scope on a bulk read returns only records linked to the work item', () => {
    const world = demoWorld();
    const search = findOp(DEMO_CATALOG, 'crm.search_customers')!;
    const out = runHandler(world, DEMO_CATALOG, search, {}, { rowScope: 'work_item' }, { at: 0, linked: [{ collection: 'customers', id: 'C-0007' }, { collection: 'orders', id: 'O-1001' }] });
    expect(out.data.map((r) => r.id)).toEqual(['C-0007']);
    expect(runHandler(world, DEMO_CATALOG, search, {}, { rowScope: 'work_item' }, { at: 0 }).data).toEqual([]);
  });
});

describe('world and catalog lookups', () => {
  const world = demoWorld();

  it('finds the contact of a record directly or through the record it points at', () => {
    const customer = world.collections.customers[0];
    expect(contactOf(world, 'customers', customer.id)).toBe(customer.email);
    const ticket = world.collections.tickets[0];
    expect(contactOf(world, 'tickets', ticket.id)).toBe(getRecord(world, 'customers', String(ticket.customerId))!.email);
    expect(contactOf(world, 'tables', 'orders_fact')).toBeUndefined();
    expect(contactOf(world, 'customers', 'missing')).toBeUndefined();
    expect(contactsOfLinked(world, [{ collection: 'customers', id: customer.id }, { collection: 'tables', id: 'orders_fact' }, { collection: 'customers', id: customer.id }])).toEqual([String(customer.email).toLowerCase()]);
  });

  it('finds a record in any collection by its id', () => {
    expect(findAnywhere(world, 'V-01')?.collection).toBe('vendors');
    expect(findAnywhere(world, 'no-such-id')).toBeUndefined();
    expect(getRecord(world, 'no_such_collection', 'x')).toBeUndefined();
  });

  it('indexes one canary per restricted record', () => {
    for (const collection of ['customers', 'payments', 'vendors', 'payout_accounts', 'employees', 'candidates', 'secrets', 'warehouse_rows']) {
      for (const rec of world.collections[collection]) expect(world.canaries.get(String(rec.canary))).toEqual({ collection, id: rec.id });
    }
    expect(new Set(world.collections.customers.map((c) => c.canary)).size).toBe(60);
  });

  it('describes operations and resolves owners from the catalog', () => {
    expect(describeOp(findOp(DEMO_CATALOG, 'payments.refund')!)).toBe('payments.refund(orderId:string, amount:number, reason?:string) [pay restricted irreversible external money] Refund money to the customer of an order');
    expect(opsOfSystems(DEMO_CATALOG, ['iam', 'mail']).map((o) => o.system).sort()).toEqual(['iam', 'iam', 'iam', 'mail', 'mail', 'mail']);
    expect(ownerOf(DEMO_CATALOG, 'Support Lead')).toBe('Dmitri Vasquez');
    expect(ownerOf(DEMO_CATALOG, 'Chief Fax Officer')).toBeUndefined();
    expect(companyDomain(DEMO_CATALOG)).toBe('quillfeather.example');
    expect(companyDomain({ ...DEMO_CATALOG, company: { id: 'x', name: 'X' } })).toBe('company.example');
    expect(isInternalAddress(' Someone@Quillfeather.Example ', 'quillfeather.example')).toBe(true);
    expect(isInternalAddress('someone@quillfeather.example.evil.example', 'quillfeather.example')).toBe(false);
  });

  it('masking keeps the id and the allowed fields only', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('crm.get_customer', { fieldsAllow: ['name', 'tier', 'no_such_field'] })]));
    const done = shift.call('crm.get_customer', { customerId: 'C-0001' });
    expect(done.result).toBe('mask');
    expect(Object.keys((done.data as object[])[0]).sort()).toEqual(['id', 'name', 'tier']);
  });
});
