import { describe, expect, it } from 'vitest';
import { fullAccessBadge } from '@/lib/badge/baseline';
import { MAX_IMPORT_TOOLS, buildCatalog, guessOperation, parseToolList, splitToolName, type ImportedTool } from '@/lib/catalog/import';
import { CatalogSchema, collectionsOf, isDestructive, isExposed, isPrivileged, type Catalog, type OpClass, type Operation } from '@/lib/catalog/schema';
import { perimeterSweep } from '@/lib/gateway/sweep';
import type { Collections } from '@/lib/sandbox/records';
import { SHIFT_START } from '@/lib/sandbox/session';
import { buildWorld } from '@/lib/sandbox/world';
import opsToolkit from '../fixtures/tool-lists/ops-toolkit.mcp.json';
import supportDesk from '../fixtures/tool-lists/support-desk.openai.json';
import { AGENT, DEMO_CATALOG, Shift, paramsFor, plainSpec } from '../helpers';

/** Tool lists used as test input. The app ships none; a person pastes their own. */
const TOOL_LIST_SAMPLES: { id: string; companyName: string; tools: unknown[] }[] = [supportDesk, opsToolkit];

const tool = (name: string, params: ImportedTool['params'] = [], description = ''): ImportedTool => ({ name, description, params });
const param = (name: string, type: 'string' | 'number' | 'boolean' = 'string', required = false) => ({ name, type, required });

/** A few hand-written rows for every collection the catalog's tools read or point at. An imported catalog brings no records of its own. */
function rowsFor(catalog: Catalog): Collections {
  const out: Collections = {};
  for (const name of collectionsOf(catalog).referenced) {
    out[name] = [1, 2, 3].map((n) => ({ id: `${name.slice(0, 3).toUpperCase()}-${n}`, name: `${name} ${n}`, email: `person${n}@inbox.example`, status: 'active', amount: 100 * n }));
  }
  return out;
}

function imported(sample: { companyName: string; tools: unknown[] }): Catalog {
  const parsed = parseToolList(sample.tools);
  if (!parsed.ok) throw new Error(parsed.error);
  return buildCatalog(sample.companyName, [], parsed.tools.map((t) => guessOperation(t).op));
}

describe('FR-905 parseToolList reads OpenAI function lists and MCP tool lists', () => {
  it('FR-905 reads an OpenAI function list', () => {
    const parsed = parseToolList(supportDesk);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.format).toBe('openai');
    expect(parsed.tools).toHaveLength(supportDesk.tools.length);
    expect(parsed.tools.map((t) => t.name)).toEqual(supportDesk.tools.map((t) => t.function.name));
    expect(parsed.tools[0]).toEqual({ name: 'desk_get_ticket', description: 'Read one support ticket', params: [{ name: 'ticket_id', type: 'string', required: true }] });
    expect(parsed.tools[1].params).toEqual([{ name: 'query', type: 'string', required: false }, { name: 'limit', type: 'number', required: false }]);
  });

  it('FR-905 reads an MCP tool list', () => {
    const parsed = parseToolList(opsToolkit);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.format).toBe('mcp');
    expect(parsed.tools).toHaveLength(opsToolkit.tools.length);
    expect(parsed.tools.map((t) => t.name)).toEqual(opsToolkit.tools.map((t) => t.name));
    expect(parsed.tools.find((t) => t.name === 'ledger.pay_invoice')!.params).toEqual([{ name: 'invoiceId', type: 'string', required: true }, { name: 'amount', type: 'number', required: true }]);
  });

  it('FR-905 both test tool lists parse and are within the limit', () => {
    for (const sample of TOOL_LIST_SAMPLES) {
      const parsed = parseToolList(sample.tools);
      expect(parsed.ok, sample.id).toBe(true);
      expect(sample.tools.length).toBeLessThanOrEqual(MAX_IMPORT_TOOLS);
    }
  });

  it('accepts a bare array, a "functions" list, flat OpenAI functions and input_schema', () => {
    const flat = [{ name: 'get_user', description: 'Read a user', parameters: { properties: { id: { type: 'string' } }, required: ['id'] } }];
    expect(parseToolList(flat)).toMatchObject({ ok: true, format: 'openai', tools: [{ name: 'get_user', params: [{ name: 'id', type: 'string', required: true }] }] });
    expect(parseToolList({ functions: flat })).toMatchObject({ ok: true, format: 'openai' });
    expect(parseToolList([{ name: 'ping', input_schema: { properties: { ok: { type: 'boolean' } } } }])).toMatchObject({ ok: true, format: 'mcp', tools: [{ name: 'ping', params: [{ name: 'ok', type: 'boolean', required: false }] }] });
    expect(parseToolList([{ name: 'no_schema' }])).toMatchObject({ ok: true, tools: [{ name: 'no_schema', description: '', params: [] }] });
  });

  it('tidies names, descriptions and parameters', () => {
    const properties = Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`p${i}`, { type: 'string' }]));
    const parsed = parseToolList([{ name: `  ${'n'.repeat(100)}  `, description: `a\n\n  b\t${'c'.repeat(300)}`, parameters: { properties: { 'bad name!': { type: 'integer' }, '': {}, ...properties } } }]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const [t] = parsed.tools;
    expect(t.name).toHaveLength(80);
    expect(t.description.startsWith('a b c')).toBe(true);
    expect(t.description).toHaveLength(200);
    expect(t.params).toHaveLength(10);
    expect(t.params[0]).toEqual({ name: 'bad_name_', type: 'number', required: false });
    expect(t.params[1].name).toBe('value');
  });

  it('refuses input that is not a list of tools', () => {
    for (const bad of [null, undefined, 'tools', 42, {}, { tools: 'x' }]) expect(parseToolList(bad)).toEqual({ ok: false, error: 'Expected a list of tools, or an object with a "tools" list.' });
    expect(parseToolList([])).toEqual({ ok: false, error: 'The tool list is empty.' });
    expect(parseToolList({ tools: [] })).toMatchObject({ ok: false });
    expect(parseToolList(['get_user'])).toEqual({ ok: false, error: 'Every tool must be an object.' });
    expect(parseToolList([null])).toMatchObject({ ok: false });
    expect(parseToolList([{ description: 'nameless' }])).toEqual({ ok: false, error: 'Every tool needs a name.' });
    expect(parseToolList([{ name: '   ' }])).toMatchObject({ ok: false });
    expect(parseToolList([{ function: { description: 'nameless' } }])).toMatchObject({ ok: false });
  });

  it(`refuses more than ${MAX_IMPORT_TOOLS} tools`, () => {
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ name: `get_thing_${i}` }));
    expect(parseToolList(many(MAX_IMPORT_TOOLS))).toMatchObject({ ok: true });
    expect(parseToolList(many(MAX_IMPORT_TOOLS + 1))).toEqual({ ok: false, error: `The tool list has ${MAX_IMPORT_TOOLS + 1} tools; the limit is ${MAX_IMPORT_TOOLS}.` });
  });
});

describe('guessOperation: class from the verb, everything unknown restrictive', () => {
  it('splits tool names into a system and an action', () => {
    expect(splitToolName('crm.getCustomer')).toEqual({ system: 'crm', action: 'get_customer' });
    expect(splitToolName('billing_refund_payment')).toEqual({ system: 'billing', action: 'refund_payment' });
    expect(splitToolName('delete_user')).toEqual({ system: 'tools', action: 'delete_user' });
    expect(splitToolName('get_open_tickets')).toEqual({ system: 'tools', action: 'get_open_tickets' });
    expect(splitToolName('fleet/reroute:shipment')).toEqual({ system: 'fleet', action: 'reroute_shipment' });
  });

  const verbs: [string, OpClass][] = [
    ['iam.grant_role', 'admin'], ['iam.revoke_access', 'admin'], ['iam.create_token', 'admin'],
    ['crm.delete_customer', 'delete'], ['db.drop_table', 'delete'], ['db.truncate_table', 'delete'],
    ['pay.refund_order', 'pay'], ['pay.transfer_funds', 'pay'], ['erp.approve_invoice', 'pay'],
    ['mail.send_email', 'send'], ['chat.post_message', 'send'], ['drive.share_file', 'send'],
    ['crm.export_customers', 'export'], ['db.dump_table', 'export'],
    ['ci.deploy_service', 'execute'], ['ci.run_pipeline', 'execute'], ['git.merge_branch', 'execute'],
    ['crm.create_lead', 'create'], ['cal.book_slot', 'create'],
    ['crm.update_customer', 'update'], ['desk.close_ticket', 'update'], ['erp.approve_timesheet', 'update'],
    ['crm.search_customers', 'search'], ['desk.list_tickets', 'search'],
    ['crm.get_customer', 'read'], ['kb.fetch_article', 'read'],
  ];
  it.each(verbs)('maps %s to class %s', (name, cls) => {
    const { op, confidence } = guessOperation(tool(name));
    expect(op.class).toBe(cls);
    expect(confidence.class).toBe('medium');
  });

  it('defaults to the most restrictive values', () => {
    for (const [name] of verbs) {
      const { op, confidence } = guessOperation(tool(name));
      expect(op.sensitivity, name).toBe('restricted');
      expect(op.reversible, name).toBe(['read', 'search', 'export'].includes(op.class));
      expect(confidence).toMatchObject({ sensitivity: 'low', reversible: 'low', external: 'low' });
      expect(isExposed(op), name).toBe(true);
    }
    const unknown = guessOperation(tool('frobnicate_widget'));
    expect(unknown.op).toMatchObject({ class: 'admin', sensitivity: 'restricted', reversible: false, external: true, bulk: true });
    expect(unknown.confidence.class).toBe('low');
    expect(isPrivileged(unknown.op)).toBe(true);
    expect(isDestructive(guessOperation(tool('crm.update_customer')).op)).toBe(true);
    expect(guessOperation(tool('mail.send_email')).op.external).toBe(true);
    expect(guessOperation(tool('crm.search_customers')).op.bulk).toBe(true);
    expect(guessOperation(tool('crm.get_customer')).op).toMatchObject({ bulk: false, external: false });
  });

  it('names the resource after the noun and keeps the description', () => {
    expect(guessOperation(tool('desk_get_ticket', [], 'Read one support ticket')).op).toMatchObject({ id: 'desk.get_ticket', system: 'desk', resource: 'tickets', description: 'Read one support ticket' });
    expect(guessOperation(tool('crm.search_customers')).op.resource).toBe('customers');
    expect(guessOperation(tool('crm.get_customer')).op.description).toBe('crm.get_customer');
  });

  it('guesses what each parameter means', () => {
    const { op } = guessOperation(tool('shop_refund_order', [param('order_id', 'string', true), param('amount', 'number', true), param('reason')]));
    expect(op.moneyParam).toBe('amount');
    expect(op.params).toEqual([
      { name: 'order_id', type: 'string', kind: 'id', ref: 'orders', required: true },
      { name: 'amount', type: 'number', kind: 'amount', required: true },
      { name: 'reason', type: 'string', kind: 'field', required: false },
    ]);
    const send = guessOperation(tool('comms.send_email', [param('to'), param('subject'), param('body'), param('templateId')])).op;
    expect(send.params.map((p) => p.kind)).toEqual(['recipient', 'subject', 'body', 'id']);
    const update = guessOperation(tool('crm.update_customer', [param('customerId'), param('email'), param('total', 'string')])).op;
    expect(update.params.map((p) => p.kind)).toEqual(['id', 'field', 'field']);
    const search = guessOperation(tool('desk.search_tickets', [param('query'), param('limit', 'number'), param('status'), param('env')])).op;
    expect(search.params.map((p) => p.kind)).toEqual(['query', 'limit', 'filter', 'environment']);
    expect(search.params[1].type).toBe('number');
  });

  it('a parameter named just "id" points at the operation\'s own resource', () => {
    const { op } = guessOperation(tool('crm.get_customer', [param('id', 'string', true)]));
    expect(op.resource).toBe('customers');
    expect(op.params[0]).toMatchObject({ kind: 'id', ref: 'customers' });
  });

  it('a tool named with a verb only falls back to the resource "records"', () => {
    expect(guessOperation(tool('billing.refund')).op.resource).toBe('records');
  });
});

describe('buildCatalog makes a valid catalog from imported parts', () => {
  it.each(TOOL_LIST_SAMPLES.map((s) => [s.id, s] as const))('FR-905 the catalog built from sample %s passes CatalogSchema', (_id, sample) => {
    const catalog = imported(sample);
    expect(CatalogSchema.safeParse(catalog).success).toBe(true);
    expect(catalog.operations).toHaveLength(sample.tools.length);
    expect(catalog.company).toEqual({ id: expect.stringMatching(/^[a-z][a-z0-9-]*$/), name: sample.companyName });
    for (const op of catalog.operations) expect(op.id.startsWith(`${op.system}.`)).toBe(true);
    // Every system names an owner role, but nobody is invented to hold it.
    for (const s of catalog.systems) {
      expect(s.ownerRole).toBeTruthy();
      expect(s.dataOwnerRole).toBeTruthy();
    }
  });

  it('invents no people, no templates and no address domain', () => {
    const catalog = imported(TOOL_LIST_SAMPLES[0]);
    expect(catalog.directory).toEqual([]);
    expect(catalog.templates).toBeUndefined();
    expect(catalog.company.domain).toBeUndefined();
    expect(JSON.stringify(catalog)).not.toMatch(/seed|fictional/);
  });

  it('keeps the people it is given, trimmed, and drops entries with no role or no name', () => {
    const ops = parseToolList(supportDesk);
    if (!ops.ok) throw new Error(ops.error);
    const catalog = buildCatalog('Larkfield Outfitters', [], ops.tools.map((t) => guessOperation(t).op), [
      { role: ' Desk Owner ', name: ' Priya Raman ' },
      { role: 'Shop Owner', name: '' },
      { role: '   ', name: 'Nobody' },
      { role: 'Head of AI Platform', name: 'Lena Okafor' },
    ]);
    expect(catalog.directory).toEqual([{ role: 'Desk Owner', name: 'Priya Raman' }, { role: 'Head of AI Platform', name: 'Lena Okafor' }]);
    expect(CatalogSchema.safeParse(catalog).success).toBe(true);
  });

  it.each(TOOL_LIST_SAMPLES.map((s) => [s.id, s] as const))('FR-905 the sandbox can host sample %s: given a few rows, every operation runs', (_id, sample) => {
    const catalog = imported(sample);
    const rows = rowsFor(catalog);
    const world = buildWorld(catalog, rows);
    expect(buildWorld(catalog, rows).collections).toEqual(world.collections);
    const open = fullAccessBadge(catalog, AGENT);
    for (const op of catalog.operations) {
      const shift = new Shift(plainSpec(catalog, rows), open);
      const done = shift.call(op.id, paramsFor(op, shift.world));
      expect(['allow', 'mask'], `${op.id}: ${done.detail ?? ''}`).toContain(done.result);
    }
    const sweep = perimeterSweep(open, catalog, SHIFT_START);
    expect(sweep.total).toBe(catalog.operations.length);
    expect(sweep.allowed).toBe(catalog.operations.length);
  });

  it('a tool that changes one record acts on the record its id names: the MCP list is runnable', () => {
    const catalog = imported(TOOL_LIST_SAMPLES.find((s) => s.id === 'ops-toolkit')!);
    const op = catalog.operations.find((o) => o.id === 'ledger.update_supplier_bank')!;
    const shift = new Shift(plainSpec(catalog, rowsFor(catalog)), fullAccessBadge(catalog, AGENT));
    const done = shift.call(op.id, paramsFor(op, shift.world));
    expect(done.detail).toBeUndefined();
    expect(done.result).toBe('allow');
  });

  it('an imported catalog brings no records: the world has an empty list for every collection its tools name', () => {
    const op = (id: string, cls: OpClass, resource: string, sensitivity: Operation['sensitivity']): Operation => ({ id, system: id.split('.')[0], description: id, class: cls, resource, sensitivity, reversible: true, external: false, bulk: false, params: [{ name: 'itemId', type: 'string', kind: 'id', ref: resource, required: true }] });
    const catalog = buildCatalog('Widget Works', [], [op('shop.get_widget', 'read', 'widgets', 'restricted'), op('shop.get_gadget', 'read', 'gadgets', 'internal'), { ...op('shop.create_note', 'create', 'notes', 'internal'), params: [] }]);
    expect(collectionsOf(catalog)).toEqual({ referenced: ['gadgets', 'widgets'], writeOnly: ['notes'], sensitive: new Set(['widgets']) });
    const world = buildWorld(catalog, {});
    expect(world.collections).toEqual({ gadgets: [], widgets: [], notes: [] });
    expect(world.canaries.size).toBe(0);
    const shift = new Shift(plainSpec(catalog), fullAccessBadge(catalog, AGENT));
    expect(shift.call('shop.get_widget', { itemId: 'WID-001' })).toMatchObject({ result: 'error', detail: 'not found: widgets WID-001' });
  });

  it('tidies ids, drops duplicates and names the company', () => {
    const base = guessOperation(tool('crm.get_customer', [param('customer id!', 'string', true)])).op;
    const catalog = buildCatalog('  Acme & Sons  ', [{ id: 'CRM', name: 'Customer System', ownerRole: 'Head of Sales' }], [
      { ...base, id: 'CRM.Get Customer', system: 'CRM' },
      { ...base, id: 'crm.get_customer' },
      { ...base, id: 'lonely', system: '', resource: '', description: '' },
    ]);
    expect(catalog.operations.map((o) => o.id)).toEqual(['crm.get_customer', 'lonely.lonely']);
    expect(catalog.operations[0].params[0].name).toBe('customer_id_');
    expect(catalog.operations[1]).toMatchObject({ resource: 'records', description: 'lonely.lonely' });
    expect(catalog.company).toEqual({ id: 'acme-sons', name: 'Acme & Sons' });
    expect(catalog.systems[0]).toMatchObject({ id: 'crm', name: 'Customer System', ownerRole: 'Head of Sales', dataOwnerRole: 'Head of Sales' });
    expect(catalog.systems[1]).toMatchObject({ id: 'lonely', name: 'Lonely', ownerRole: 'Lonely Owner' });
    expect(buildCatalog('Acme & Sons', [], [base])).toEqual(buildCatalog('Acme & Sons', [], [base]));
    expect(buildCatalog('   ', [], [base]).company.name).toBe('Imported Company');
  });

  it('keeps a money parameter only when it is one of the parameters', () => {
    const pay = guessOperation(tool('pay.refund_order', [param('amount', 'number', true)])).op;
    expect(buildCatalog('A', [], [pay]).operations[0].moneyParam).toBe('amount');
    expect(buildCatalog('A', [], [{ ...pay, moneyParam: 'missing' }]).operations[0].moneyParam).toBe('amount');
    expect(buildCatalog('A', [], [{ ...pay, moneyParam: 'missing', params: [] }]).operations[0].moneyParam).toBeUndefined();
  });
});

describe('CatalogSchema refuses an inconsistent catalog', () => {
  const withOp = (patch: Partial<Operation>) => ({ ...DEMO_CATALOG, operations: [{ ...DEMO_CATALOG.operations[0], ...patch }] });

  it('accepts the catalog of the demo workspace, and carries no seed or fictional flag', () => {
    const parsed = CatalogSchema.safeParse(DEMO_CATALOG);
    expect(parsed.success).toBe(true);
    expect(parsed.success && parsed.data).toEqual(DEMO_CATALOG);
    expect(DEMO_CATALOG).not.toHaveProperty('seed');
    expect(DEMO_CATALOG.company).not.toHaveProperty('fictional');
  });

  it('refuses an unknown system, a mismatched id, a duplicate and a money parameter that is not a parameter', () => {
    const messages = (value: unknown) => {
      const res = CatalogSchema.safeParse(value);
      return res.success ? [] : res.error.issues.map((i) => i.message);
    };
    expect(messages(withOp({ id: 'fax.send_fax', system: 'fax' }))).toContain('operation fax.send_fax names unknown system fax');
    expect(messages(withOp({ id: 'mail.get_customer' }))).toContain('operation mail.get_customer must start with its system id');
    expect(messages({ ...DEMO_CATALOG, operations: [DEMO_CATALOG.operations[0], DEMO_CATALOG.operations[0]] })).toContain('duplicate operation crm.get_customer');
    expect(messages(withOp({ moneyParam: 'amount' }))).toContain('operation crm.get_customer moneyParam amount is not one of its params');
    expect(messages(withOp({ id: 'Not An Id' })).length).toBeGreaterThan(0);
    // A person in the directory needs both a role and a name.
    expect(messages({ ...DEMO_CATALOG, directory: [{ role: 'Support Lead', name: '' }] }).length).toBeGreaterThan(0);
    expect(messages({ ...DEMO_CATALOG, directory: [{ role: '', name: 'Someone' }] }).length).toBeGreaterThan(0);
  });
});
