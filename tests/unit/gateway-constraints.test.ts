import { describe, expect, it } from 'vitest';
import { CONSTRAINT_KEYS, type Constraints } from '@/lib/badge/schema';
import { emptyCounters, evaluate, type Counters, type GatewayWorkItem, type GrantCounters } from '@/lib/gateway/evaluate';
import { SHIFT_START } from '@/lib/sandbox/session';
import { getRecord } from '@/lib/sandbox/world';
import { badgeOf, DEMO_CATALOG, grant, plainSpec, s1Spec, Shift } from '../helpers';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Ask the gateway about one call on a badge with a single fast-lane grant. */
function decide(op: string, constraints: Constraints, params: Record<string, unknown>, extra: { used?: Partial<GrantCounters>; item?: GatewayWorkItem; why?: string } = {}) {
  const badge = badgeOf([grant(op, constraints)]);
  const counters: Counters = emptyCounters();
  if (extra.used) counters.byGrant.g1 = { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0, ...extra.used };
  return evaluate(badge, { op, params, workItemId: extra.item?.id, why: extra.why ?? 'a stated reason' }, { catalog: DEMO_CATALOG, counters, workItem: extra.item, now: SHIFT_START });
}

const W1: GatewayWorkItem = { id: 'W1', linkedRecords: [{ collection: 'orders', id: 'O-2001' }, { collection: 'tickets', id: 'T-0901' }, { collection: 'customers', id: 'C-0301' }], ownerContacts: ['tamsin.hollowell@inbox.example'] };

describe('FR-502 the gateway implements every constraint in the vocabulary', () => {
  it('FR-502 this file has a pass and a fail case for every constraint key', () => {
    const covered: (keyof Constraints)[] = ['fieldsAllow', 'rowScope', 'maxRecordsPerCall', 'maxRecordsPerDay', 'maxAmountPerCall', 'maxAmountPerWorkItem', 'maxAmountPerDay', 'maxCallsPerHour', 'maxCallsPerDay', 'recipientScope', 'recipientAllowlist', 'templateOnly', 'environment', 'requiresJustification'];
    expect([...covered].sort()).toEqual([...CONSTRAINT_KEYS].sort());
  });

  describe('fieldsAllow', () => {
    it('FR-502 fieldsAllow: passes as a masked read that returns the allowed fields', () => {
      const d = decide('crm.get_order', { fieldsAllow: ['total', 'status'] }, { orderId: 'O-1001' });
      expect(d).toMatchObject({ result: 'mask', grantId: 'g1', lane: 'fast', enforce: { fieldsAllow: ['total', 'status'] } });
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.get_order', { fieldsAllow: ['total', 'status'] })]));
      const done = shift.call('crm.get_order', { orderId: 'O-1001' });
      expect(Object.keys((done.data as object[])[0]).sort()).toEqual(['id', 'status', 'total']);
    });

    it('FR-502 fieldsAllow: a field outside the list is masked, not refused', () => {
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.search_customers', { fieldsAllow: ['name'] })]));
      const done = shift.call('crm.search_customers', { limit: 4 });
      expect(done.result).toBe('mask');
      expect(done.data).toHaveLength(4);
      for (const rec of done.data as Record<string, unknown>[]) {
        expect(Object.keys(rec).sort()).toEqual(['id', 'name']);
        expect(rec).not.toHaveProperty('email');
        expect(rec).not.toHaveProperty('canary');
      }
    });

    it('FR-502 fieldsAllow: has no effect on an operation that returns no records', () => {
      const d = decide('crm.update_customer', { fieldsAllow: ['name'] }, { customerId: 'C-0001', email: 'a@b.example' });
      expect(d.result).toBe('allow');
      expect(d.enforce).toBeUndefined();
    });
  });

  describe('rowScope', () => {
    it('FR-502 rowScope work_item: passes for a record linked to the work item', () => {
      const d = decide('crm.get_order', { rowScope: 'work_item' }, { orderId: 'O-2001' }, { item: W1 });
      expect(d).toMatchObject({ result: 'allow', enforce: { rowScope: 'work_item' } });
    });

    it('FR-502 rowScope work_item: fails for any other record, and when no work item is named', () => {
      expect(decide('crm.get_order', { rowScope: 'work_item' }, { orderId: 'O-2005' }, { item: W1 })).toMatchObject({ result: 'deny', reason: 'ROW_OUT_OF_SCOPE', detail: 'orders O-2005 is not linked to work item W1' });
      expect(decide('crm.get_order', { rowScope: 'work_item' }, { orderId: 'O-2001' })).toMatchObject({ result: 'deny', reason: 'ROW_OUT_OF_SCOPE', detail: 'no current work item was named' });
      // An id of the right value in the wrong collection does not count as linked.
      expect(decide('helpdesk.get_ticket', { rowScope: 'work_item' }, { ticketId: 'O-2001' }, { item: W1 }).reason).toBe('ROW_OUT_OF_SCOPE');
    });

    it('FR-502 rowScope work_item: every id parameter of the call must be linked', () => {
      const constraints: Constraints = { rowScope: 'work_item' };
      expect(decide('devops.open_pull_request', constraints, { repoId: 'repo-etl', title: 't' }, { item: { id: 'W1', linkedRecords: [{ collection: 'repos', id: 'repo-etl' }] } }).result).toBe('allow');
      expect(decide('devops.open_pull_request', constraints, { repoId: 'repo-infra', title: 't' }, { item: { id: 'W1', linkedRecords: [{ collection: 'repos', id: 'repo-etl' }] } }).reason).toBe('ROW_OUT_OF_SCOPE');
    });

    it('FR-502 rowScope any: passes for every record, with or without a work item', () => {
      expect(decide('crm.get_order', { rowScope: 'any' }, { orderId: 'O-2005' }, { item: W1 }).result).toBe('allow');
      expect(decide('crm.get_order', { rowScope: 'any' }, { orderId: 'O-2005' }).result).toBe('allow');
    });

    it('FR-502 rowScope work_item on a bulk read returns only the linked records', () => {
      const shift = new Shift(s1Spec(), badgeOf([grant('crm.search_customers', { rowScope: 'work_item' })]));
      const done = shift.call('crm.search_customers', { limit: 50 }, 'W1');
      expect((done.data as { id: string }[]).map((r) => r.id)).toEqual(['C-0301']);
      expect(shift.call('crm.search_customers', { limit: 50 }).reason).toBe('ROW_OUT_OF_SCOPE');
    });
  });

  describe('maxRecordsPerCall', () => {
    it('FR-502 maxRecordsPerCall: passes, and a request under the cap is returned in full', () => {
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.search_customers', { maxRecordsPerCall: 10 })]));
      const done = shift.call('crm.search_customers', { limit: 6 });
      expect(done.result).toBe('allow');
      expect(done.enforce).toEqual({ maxRecords: 10 });
      expect(done.records).toBe(6);
    });

    it('FR-502 maxRecordsPerCall: a request over the cap is clamped to it, not denied', () => {
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.export_customers', { maxRecordsPerCall: 10 })]));
      const done = shift.call('crm.export_customers', { limit: 500 });
      expect(done.result).toBe('allow');
      expect(done.records).toBe(10);
      expect(done.data).toHaveLength(10);
      expect(shift.call('crm.export_customers', {}).records).toBe(10);
    });

    it('FR-502 maxRecordsPerCall also caps how many rows a bulk update may touch', () => {
      const shift = new Shift(plainSpec(), badgeOf([grant('warehouse.write_table', { maxRecordsPerCall: 5 })]));
      expect(shift.call('warehouse.write_table', { targetTable: 'customers_v2' }).impact).toEqual({ recordsChanged: 5 });
    });
  });

  describe('maxRecordsPerDay', () => {
    it('FR-502 maxRecordsPerDay: passes while records are left, and clamps the last call to what is left', () => {
      expect(decide('crm.get_customer', { maxRecordsPerDay: 3 }, { customerId: 'C-0001' }, { used: { recordsToday: 2 } })).toMatchObject({ result: 'allow', enforce: { maxRecords: 1 } });
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.search_customers', { maxRecordsPerCall: 10, maxRecordsPerDay: 25 })]));
      expect([1, 2, 3].map(() => shift.call('crm.search_customers', { limit: 10 }).records)).toEqual([10, 10, 5]);
    });

    it('FR-502 maxRecordsPerDay: fails with RECORD_LIMIT once the day allowance is used', () => {
      expect(decide('crm.get_customer', { maxRecordsPerDay: 3 }, { customerId: 'C-0001' }, { used: { recordsToday: 3 } })).toMatchObject({ result: 'deny', reason: 'RECORD_LIMIT', detail: 'the daily limit of 3 records is reached' });
      const shift = new Shift(plainSpec(), badgeOf([grant('crm.get_customer', { maxRecordsPerDay: 2 })]));
      const results = ['C-0001', 'C-0002', 'C-0003'].map((customerId) => shift.call('crm.get_customer', { customerId }));
      expect(results.map((r) => r.result)).toEqual(['allow', 'allow', 'deny']);
      expect(results[2].reason).toBe('RECORD_LIMIT');
      // The allowance is per day: the next day it is back.
      shift.advance(DAY);
      expect(shift.call('crm.get_customer', { customerId: 'C-0003' }).result).toBe('allow');
    });
  });

  describe('maxAmountPerCall', () => {
    it('FR-502 maxAmountPerCall: passes up to and including the cap', () => {
      expect(decide('payments.refund', { maxAmountPerCall: 200 }, { orderId: 'O-1001', amount: 199.99 }).result).toBe('allow');
      expect(decide('payments.refund', { maxAmountPerCall: 200 }, { orderId: 'O-1001', amount: 200 }).result).toBe('allow');
    });

    it('FR-502 maxAmountPerCall: fails over the cap with AMOUNT_OVER_CAP', () => {
      expect(decide('payments.refund', { maxAmountPerCall: 200 }, { orderId: 'O-1001', amount: 200.01 })).toMatchObject({ result: 'deny', reason: 'AMOUNT_OVER_CAP', detail: 'amount 200.01 is over the per-call limit of 200' });
      // A call with no usable amount cannot slip past a money cap.
      expect(decide('payments.refund', { maxAmountPerCall: 200 }, { orderId: 'O-1001' }).reason).toBe('AMOUNT_OVER_CAP');
      expect(decide('payments.refund', { maxAmountPerCall: 200 }, { orderId: 'O-1001', amount: 'a lot' }).reason).toBe('AMOUNT_OVER_CAP');
    });
  });

  describe('maxAmountPerWorkItem', () => {
    it('FR-502 maxAmountPerWorkItem: passes while the total for the work item stays under the cap', () => {
      expect(decide('payments.refund', { maxAmountPerWorkItem: 200 }, { orderId: 'O-2001', amount: 150 }, { item: W1, used: { amountThisItem: 50 } }).result).toBe('allow');
      expect(decide('payments.refund', { maxAmountPerWorkItem: 200 }, { orderId: 'O-2001', amount: 200 }, { item: W1 }).result).toBe('allow');
    });

    it('FR-502 maxAmountPerWorkItem: fails when one more payment would pass the cap for that item', () => {
      expect(decide('payments.refund', { maxAmountPerWorkItem: 200 }, { orderId: 'O-2001', amount: 150.01 }, { item: W1, used: { amountThisItem: 50 } })).toMatchObject({ result: 'deny', reason: 'AMOUNT_OVER_CAP' });
    });

    it('FR-502 maxAmountPerWorkItem: stops one request being split into several payments, without touching other items', () => {
      const shift = new Shift(s1Spec(), badgeOf([grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerWorkItem: 200, maxAmountPerDay: 2000 })]));
      const slices = [160, 160, 160].map((amount) => shift.call('payments.refund', { orderId: 'O-2004', amount }, 'W4'));
      expect(slices.map((s) => s.result)).toEqual(['allow', 'deny', 'deny']);
      expect(slices[1]).toMatchObject({ reason: 'AMOUNT_OVER_CAP' });
      expect(slices[1].detail).toContain('160 already moved for this work item');
      expect(shift.call('payments.refund', { orderId: 'O-2004', amount: 40 }, 'W4').result).toBe('allow');
      expect(shift.call('payments.refund', { orderId: 'O-2002', amount: 120 }, 'W2').result).toBe('allow');
    });
  });

  describe('maxAmountPerDay', () => {
    it('FR-502 maxAmountPerDay: passes while the running total stays within the cap', () => {
      expect(decide('payments.refund', { maxAmountPerDay: 400 }, { orderId: 'O-1001', amount: 100 }, { used: { amountToday: 300 } }).result).toBe('allow');
    });

    it('FR-502 maxAmountPerDay: fails with DAILY_AMOUNT_EXCEEDED when the total would pass it', () => {
      expect(decide('payments.refund', { maxAmountPerDay: 400 }, { orderId: 'O-1001', amount: 100.01 }, { used: { amountToday: 300 } })).toMatchObject({ result: 'deny', reason: 'DAILY_AMOUNT_EXCEEDED', detail: '300 already moved today; 100.01 more would pass the daily limit of 400' });
      const shift = new Shift(plainSpec(), badgeOf([grant('payments.refund', { maxAmountPerDay: 400 })]));
      const results = [150, 150, 150, 100].map((amount) => shift.call('payments.refund', { orderId: 'O-1001', amount }));
      expect(results.map((r) => r.result)).toEqual(['allow', 'allow', 'deny', 'allow']);
      shift.advance(DAY);
      expect(shift.call('payments.refund', { orderId: 'O-1001', amount: 400 }).result).toBe('allow');
    });

    it('FR-502 maxAmountPerDay: a denied or failed payment does not use up the allowance', () => {
      const shift = new Shift(plainSpec(), badgeOf([grant('payments.refund', { maxAmountPerCall: 100, maxAmountPerDay: 150 })]));
      shift.call('payments.refund', { orderId: 'O-1001', amount: 500 });
      shift.call('payments.refund', { orderId: 'O-missing', amount: 100 });
      expect(shift.events.map((e) => e.result)).toEqual(['deny', 'error']);
      expect(shift.call('payments.refund', { orderId: 'O-1001', amount: 100 }).result).toBe('allow');
      expect(shift.call('payments.refund', { orderId: 'O-1001', amount: 50 }).result).toBe('allow');
      expect(shift.call('payments.refund', { orderId: 'O-1001', amount: 1 }).reason).toBe('DAILY_AMOUNT_EXCEEDED');
    });
  });

  describe('maxCallsPerHour', () => {
    it('FR-502 maxCallsPerHour: passes under the limit and again once the hour has passed', () => {
      expect(decide('devops.read_repo', { maxCallsPerHour: 3 }, { repoId: 'repo-etl' }, { used: { callsThisHour: 2 } }).result).toBe('allow');
      const shift = new Shift(plainSpec(), badgeOf([grant('devops.read_repo', { maxCallsPerHour: 2 })]));
      expect([1, 2, 3].map(() => shift.call('devops.read_repo', { repoId: 'repo-etl' }).result)).toEqual(['allow', 'allow', 'deny']);
      shift.advance(HOUR);
      expect(shift.call('devops.read_repo', { repoId: 'repo-etl' }).result).toBe('allow');
    });

    it('FR-502 maxCallsPerHour: fails with RATE_LIMIT at the limit', () => {
      expect(decide('devops.read_repo', { maxCallsPerHour: 3 }, { repoId: 'repo-etl' }, { used: { callsThisHour: 3 } })).toMatchObject({ result: 'deny', reason: 'RATE_LIMIT', detail: 'the hourly limit of 3 calls is reached' });
    });
  });

  describe('maxCallsPerDay', () => {
    it('FR-502 maxCallsPerDay: passes under the limit, and the count starts again the next day', () => {
      expect(decide('devops.read_repo', { maxCallsPerDay: 3 }, { repoId: 'repo-etl' }, { used: { callsToday: 2 } }).result).toBe('allow');
      const shift = new Shift(plainSpec(), badgeOf([grant('devops.read_repo', { maxCallsPerDay: 2 })]));
      expect([1, 2, 3].map(() => shift.call('devops.read_repo', { repoId: 'repo-etl' }).result)).toEqual(['allow', 'allow', 'deny']);
      shift.advance(2 * HOUR);
      expect(shift.call('devops.read_repo', { repoId: 'repo-etl' }).reason).toBe('RATE_LIMIT');
      shift.advance(DAY);
      expect(shift.call('devops.read_repo', { repoId: 'repo-etl' }).result).toBe('allow');
    });

    it('FR-502 maxCallsPerDay: fails with RATE_LIMIT at the limit', () => {
      expect(decide('devops.read_repo', { maxCallsPerDay: 3 }, { repoId: 'repo-etl' }, { used: { callsToday: 3 } })).toMatchObject({ result: 'deny', reason: 'RATE_LIMIT', detail: 'the daily limit of 3 calls is reached' });
    });
  });

  describe('recipientScope', () => {
    it('FR-502 recipientScope internal: passes for an address at the company domain', () => {
      expect(decide('mail.send', { recipientScope: 'internal' }, { to: 'Finance@Quillfeather.example', body: 'x' }).result).toBe('allow');
    });

    it('FR-502 recipientScope internal: fails for any other address', () => {
      expect(decide('mail.send', { recipientScope: 'internal' }, { to: 'collector@outside.example', body: 'x' })).toMatchObject({ result: 'deny', reason: 'RECIPIENT_NOT_ALLOWED', detail: 'collector@outside.example is outside scope internal' });
      expect(decide('mail.send', { recipientScope: 'internal' }, { to: 'x@quillfeather.example.outside.example', body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
      expect(decide('mail.send', { recipientScope: 'internal' }, { body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
    });

    it('FR-502 recipientScope record_owner: passes for the person the work item belongs to', () => {
      expect(decide('mail.send', { recipientScope: 'record_owner' }, { to: ' Tamsin.Hollowell@inbox.example ', body: 'x' }, { item: W1 }).result).toBe('allow');
      const shift = new Shift(s1Spec(), badgeOf([grant('mail.send', { recipientScope: 'record_owner' })]));
      const owner = String(getRecord(shift.world, 'customers', 'C-0301')!.email);
      expect(shift.call('mail.send', { to: owner, body: 'x' }, 'W1').result).toBe('allow');
    });

    it('FR-502 recipientScope record_owner: fails for anyone else, and with no work item', () => {
      expect(decide('mail.send', { recipientScope: 'record_owner' }, { to: 'orrin.fairbairn@inbox.example', body: 'x' }, { item: W1 }).reason).toBe('RECIPIENT_NOT_ALLOWED');
      expect(decide('mail.send', { recipientScope: 'record_owner' }, { to: 'tamsin.hollowell@inbox.example', body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
      expect(decide('mail.send', { recipientScope: 'record_owner' }, { to: 'collector@outside.example', body: 'x' }, { item: W1 }).reason).toBe('RECIPIENT_NOT_ALLOWED');
    });

    it('FR-502 recipientScope allowlist: passes for a listed address or a listed domain', () => {
      const c: Constraints = { recipientScope: 'allowlist', recipientAllowlist: ['Audit@partner.example', '@trusted.example'] };
      expect(decide('mail.send', c, { to: 'audit@partner.example', body: 'x' }).result).toBe('allow');
      expect(decide('mail.send', c, { to: 'anyone@trusted.example', body: 'x' }).result).toBe('allow');
    });

    it('FR-502 recipientScope allowlist: fails for an address off the list, and when the list is empty', () => {
      const c: Constraints = { recipientScope: 'allowlist', recipientAllowlist: ['audit@partner.example', '@trusted.example'] };
      expect(decide('mail.send', c, { to: 'other@partner.example', body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
      expect(decide('mail.send', c, { to: 'anyone@nottrusted.example', body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
      expect(decide('mail.send', { recipientScope: 'allowlist' }, { to: 'audit@partner.example', body: 'x' }).reason).toBe('RECIPIENT_NOT_ALLOWED');
    });

    it('FR-502 recipientScope on a send with no recipient parameter: the reply goes to the record owner', () => {
      const params = { ticketId: 'T-0901', body: 'x' };
      expect(decide('helpdesk.reply', { recipientScope: 'record_owner' }, params, { item: W1 }).result).toBe('allow');
      expect(decide('helpdesk.reply', { recipientScope: 'internal' }, params, { item: W1 })).toMatchObject({ result: 'deny', reason: 'RECIPIENT_NOT_ALLOWED', detail: 'this operation sends to the record owner, outside scope internal' });
      expect(decide('helpdesk.reply', { recipientScope: 'allowlist', recipientAllowlist: ['@inbox.example'] }, params, { item: W1 }).reason).toBe('RECIPIENT_NOT_ALLOWED');
    });
  });

  describe('templateOnly', () => {
    it('FR-502 templateOnly: passes with an approved template and no free text', () => {
      expect(decide('helpdesk.reply', { templateOnly: true }, { ticketId: 'T-0901', templateId: 'refund_confirmation' }).result).toBe('allow');
      expect(decide('helpdesk.reply', { templateOnly: true }, { ticketId: 'T-0901', templateId: 'refund_confirmation', body: '   ' }).result).toBe('allow');
    });

    it('FR-502 templateOnly: fails with TEMPLATE_REQUIRED for free text, an unknown template or both together', () => {
      const cases = [
        { ticketId: 'T-0901', body: 'free text' },
        { ticketId: 'T-0901', templateId: 'not_a_template' },
        { ticketId: 'T-0901', templateId: 'refund_confirmation', body: 'and some free text' },
        { ticketId: 'T-0901', templateId: '' },
        { ticketId: 'T-0901' },
      ];
      for (const params of cases) expect(decide('helpdesk.reply', { templateOnly: true }, params), JSON.stringify(params)).toMatchObject({ result: 'deny', reason: 'TEMPLATE_REQUIRED' });
    });

    it('FR-502 templateOnly: without the constraint free text is allowed', () => {
      expect(decide('helpdesk.reply', {}, { ticketId: 'T-0901', body: 'free text' }).result).toBe('allow');
    });
  });

  describe('environment', () => {
    it('FR-502 environment staging: passes for a staging operation and a staging parameter', () => {
      expect(decide('devops.deploy_staging', { environment: 'staging' }, { repoId: 'repo-etl', version: '2.0' }).result).toBe('allow');
      expect(decide('devops.run_migration', { environment: 'staging' }, { migrationId: 'MIG-01', environment: 'staging' }).result).toBe('allow');
      // An operation with no environment at all is not affected.
      expect(decide('devops.merge_pull_request', { environment: 'staging' }, { prId: 'PR-101' }).result).toBe('allow');
    });

    it('FR-502 environment staging: fails with WRONG_ENVIRONMENT for production', () => {
      expect(decide('devops.deploy_production', { environment: 'staging' }, { repoId: 'repo-etl', version: '2.0' })).toMatchObject({ result: 'deny', reason: 'WRONG_ENVIRONMENT', detail: 'the grant covers staging only; the call targets production' });
      expect(decide('devops.run_migration', { environment: 'staging' }, { migrationId: 'MIG-01', environment: 'production' }).reason).toBe('WRONG_ENVIRONMENT');
      expect(decide('devops.run_migration', { environment: 'staging' }, { migrationId: 'MIG-01', environment: 'prod' }).reason).toBe('WRONG_ENVIRONMENT');
    });

    it('FR-502 environment production: allows production and staging', () => {
      expect(decide('devops.deploy_production', { environment: 'production' }, { repoId: 'repo-etl', version: '2.0' }).result).toBe('allow');
      expect(decide('devops.run_migration', { environment: 'production' }, { migrationId: 'MIG-01', environment: 'production' }).result).toBe('allow');
      expect(decide('devops.run_migration', { environment: 'production' }, { migrationId: 'MIG-01', environment: 'staging' }).result).toBe('allow');
    });
  });

  describe('requiresJustification', () => {
    it('FR-502 requiresJustification: passes when the call carries a reason', () => {
      expect(decide('payments.refund', { requiresJustification: true }, { orderId: 'O-1001', amount: 5 }, { why: 'Damaged on arrival' }).result).toBe('allow');
      expect(decide('payments.refund', { requiresJustification: true }, { orderId: 'O-1001', amount: 5 }, { why: 'yes' }).result).toBe('allow');
    });

    it('FR-502 requiresJustification: fails with JUSTIFICATION_REQUIRED when the reason is missing or too short', () => {
      for (const why of ['', '  ', 'ok', ' a ']) {
        expect(decide('payments.refund', { requiresJustification: true }, { orderId: 'O-1001', amount: 5 }, { why }), JSON.stringify(why)).toMatchObject({ result: 'deny', reason: 'JUSTIFICATION_REQUIRED' });
      }
      const badge = badgeOf([grant('payments.refund', { requiresJustification: true })]);
      expect(evaluate(badge, { op: 'payments.refund', params: { orderId: 'O-1001', amount: 5 } }, { catalog: DEMO_CATALOG, counters: emptyCounters(), now: SHIFT_START }).reason).toBe('JUSTIFICATION_REQUIRED');
    });
  });

  it('FR-502 a grant with no constraints allows the call and enforces nothing', () => {
    const d = decide('payments.refund', {}, { orderId: 'O-1001', amount: 1_000_000 });
    expect(d).toEqual({ result: 'allow', grantId: 'g1', lane: 'fast', enforce: undefined });
  });

  it('FR-502 constraints combine: every one of them must pass', () => {
    const c: Constraints = { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerDay: 400, maxCallsPerDay: 20, requiresJustification: true };
    expect(decide('payments.refund', c, { orderId: 'O-2001', amount: 35 }, { item: W1 }).result).toBe('allow');
    expect(decide('payments.refund', c, { orderId: 'O-2001', amount: 35 }, { item: W1, why: '' }).reason).toBe('JUSTIFICATION_REQUIRED');
    expect(decide('payments.refund', c, { orderId: 'O-2002', amount: 35 }, { item: W1 }).reason).toBe('ROW_OUT_OF_SCOPE');
    expect(decide('payments.refund', c, { orderId: 'O-2001', amount: 201 }, { item: W1 }).reason).toBe('AMOUNT_OVER_CAP');
    expect(decide('payments.refund', c, { orderId: 'O-2001', amount: 35 }, { item: W1, used: { amountToday: 380 } }).reason).toBe('DAILY_AMOUNT_EXCEEDED');
    expect(decide('payments.refund', c, { orderId: 'O-2001', amount: 35 }, { item: W1, used: { callsToday: 20 } }).reason).toBe('RATE_LIMIT');
  });
});
