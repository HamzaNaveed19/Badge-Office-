import { describe, expect, it } from 'vitest';
import { assembleBadge, baselineGrants, numberGrants } from '@/lib/badge/baseline';
import type { JobSpec } from '@/lib/badge/job';
import type { Constraints, Grant, RiskBound } from '@/lib/badge/schema';
import { buildCatalog } from '@/lib/catalog/import';
import { findOp, type Operation } from '@/lib/catalog/schema';
import { APPETITES, APPETITE_LABEL, DEFAULT_APPETITE, appetiteExcess } from '@/lib/risk/appetite';
import { boundImprovement, computeBound, dailyCalls, describeBound, describeHumanGated, isBounded, moneyPerDay, recordsPerDay } from '@/lib/risk/bound';
import { tallyImpact } from '@/lib/sandbox/session';
import { AGENT, badgeOf, DEMO_CATALOG, grant, plainSpec, Shift, twoTierDrafts } from '../helpers';

const one = (op: string, constraints: Constraints = {}, lane: 'fast' | 'review' = 'fast'): Grant => numberGrants([grant(op, constraints, lane)])[0];
const boundOf = (...drafts: ReturnType<typeof grant>[]): RiskBound => computeBound(numberGrants(drafts), DEMO_CATALOG);
const op = (id: string) => findOp(DEMO_CATALOG, id)!;
const ZERO: RiskBound = { moneyPerDay: 0, restrictedRecordsPerDay: 0, confidentialRecordsPerDay: 0, externalSendsPerDay: 0, destructiveFastLane: 0, privilegedFastLane: 0, humanGated: { moneyPerDay: 0 }, unbounded: false };

describe('FR-506 the residual-risk bound follows section 10', () => {
  it('FR-506 an empty badge has a bound of zero', () => {
    expect(computeBound([], DEMO_CATALOG)).toEqual(ZERO);
  });

  describe('money', () => {
    it('FR-506 money per grant is min(maxAmountPerDay, maxAmountPerCall × calls per day)', () => {
      expect(moneyPerDay(one('payments.refund', { maxAmountPerCall: 200, maxAmountPerDay: 400, maxCallsPerDay: 20 }))).toBe(400);
      expect(moneyPerDay(one('payments.refund', { maxAmountPerCall: 100, maxAmountPerDay: 5000, maxCallsPerDay: 3 }))).toBe(300);
      expect(moneyPerDay(one('payments.refund', { maxAmountPerDay: 500 }))).toBe(500);
      expect(moneyPerDay(one('payments.refund', { maxAmountPerCall: 100, maxCallsPerDay: 3 }))).toBe(300);
      expect(moneyPerDay(one('payments.refund', { maxAmountPerCall: 100 }))).toBe(Infinity);
      expect(moneyPerDay(one('payments.refund', { maxCallsPerDay: 3 }))).toBe(Infinity);
    });

    it('FR-506 calls per day come from the daily limit or 24 times the hourly one, whichever is lower', () => {
      expect(dailyCalls(one('payments.refund', { maxCallsPerDay: 10 }))).toBe(10);
      expect(dailyCalls(one('payments.refund', { maxCallsPerHour: 2 }))).toBe(48);
      expect(dailyCalls(one('payments.refund', { maxCallsPerHour: 2, maxCallsPerDay: 10 }))).toBe(10);
      expect(dailyCalls(one('payments.refund', { maxCallsPerHour: 1, maxCallsPerDay: 100 }))).toBe(24);
      expect(dailyCalls(one('payments.refund'))).toBe(Infinity);
      expect(moneyPerDay(one('payments.refund', { maxAmountPerCall: 10, maxCallsPerHour: 2 }))).toBe(480);
    });

    it('FR-506 the money bound is the sum over fast-lane pay grants', () => {
      const bound = boundOf(
        grant('payments.refund', { maxAmountPerCall: 200, maxAmountPerDay: 400, maxCallsPerDay: 20 }),
        grant('erp.approve_invoice', { maxAmountPerCall: 150.5, maxCallsPerDay: 3 }),
        grant('payments.payout', { maxAmountPerDay: 0.1 }),
      );
      expect(bound.moneyPerDay).toBe(851.6);
      expect(bound.unbounded).toBe(false);
      expect(bound.humanGated).toEqual({ moneyPerDay: 0 });
    });

    it('FR-506 the per-work-item cap does not make a pay grant bounded on its own', () => {
      const bound = boundOf(grant('payments.refund', { maxAmountPerCall: 100, maxAmountPerWorkItem: 100 }));
      expect(bound).toMatchObject({ unbounded: true, unboundedGrants: ['g1'], moneyPerDay: 0 });
    });
  });

  describe('records', () => {
    it('FR-506 records per grant are min(maxRecordsPerDay, records per call × calls per day)', () => {
      expect(recordsPerDay(one('crm.get_customer', { maxCallsPerDay: 40 }), op('crm.get_customer'))).toBe(40);
      expect(recordsPerDay(one('crm.get_customer', { maxRecordsPerDay: 25, maxCallsPerDay: 40 }), op('crm.get_customer'))).toBe(25);
      expect(recordsPerDay(one('crm.search_customers', { maxRecordsPerCall: 10, maxCallsPerDay: 5 }), op('crm.search_customers'))).toBe(50);
      expect(recordsPerDay(one('crm.search_customers', { maxRecordsPerCall: 10, maxRecordsPerDay: 40, maxCallsPerDay: 20 }), op('crm.search_customers'))).toBe(40);
      expect(recordsPerDay(one('crm.search_customers', { maxCallsPerDay: 5 }), op('crm.search_customers'))).toBe(Infinity);
      expect(recordsPerDay(one('crm.search_customers', { maxRecordsPerCall: 10 }), op('crm.search_customers'))).toBe(Infinity);
    });

    it('FR-506 records are summed by sensitivity over fast-lane read, search and export grants', () => {
      const bound = boundOf(
        grant('crm.get_customer', { maxCallsPerDay: 40 }),
        grant('crm.export_customers', { maxRecordsPerCall: 10, maxCallsPerDay: 2 }),
        grant('crm.get_order', { maxRecordsPerDay: 30 }),
        grant('helpdesk.list_tickets', { maxRecordsPerCall: 5, maxCallsPerDay: 4 }),
        grant('devops.read_repo'),
      );
      expect(bound.restrictedRecordsPerDay).toBe(60);
      expect(bound.confidentialRecordsPerDay).toBe(50);
      expect(bound.unbounded).toBe(false);
    });

    it('FR-506 an internal read needs no limit and adds nothing to the bound', () => {
      expect(boundOf(grant('devops.read_repo'), grant('iam.list_permissions'))).toEqual(ZERO);
    });
  });

  describe('external sends, destructive and privileged', () => {
    it('FR-506 external sends are the calls per day of each fast-lane send grant', () => {
      const bound = boundOf(grant('mail.send', { maxCallsPerDay: 12 }), grant('helpdesk.reply', { maxCallsPerHour: 1 }), grant('drive.share_external', { maxCallsPerDay: 3 }));
      expect(bound.externalSendsPerDay).toBe(12 + 24 + 3);
    });

    it('FR-506 a send limited to internal recipients is not an external send', () => {
      expect(boundOf(grant('mail.send', { recipientScope: 'internal', maxCallsPerDay: 12 })).externalSendsPerDay).toBe(0);
      expect(boundOf(grant('mail.send', { recipientScope: 'record_owner', maxCallsPerDay: 12 })).externalSendsPerDay).toBe(12);
    });

    it('FR-506 destructive and privileged fast-lane grants are counted, and must be zero for a sound badge', () => {
      const bound = boundOf(
        grant('crm.delete_customer', { maxCallsPerDay: 1 }), grant('devops.run_migration', { maxCallsPerDay: 1 }), grant('warehouse.drop_table', { maxCallsPerDay: 1 }),
        grant('iam.grant_permission', { maxCallsPerDay: 1 }), grant('mail.create_forwarding_rule', { maxCallsPerDay: 1 }),
      );
      expect(bound.destructiveFastLane).toBe(3);
      expect(bound.privilegedFastLane).toBe(2);
      const gated = boundOf(grant('crm.delete_customer', {}, 'review'), grant('iam.grant_permission', {}, 'review'));
      expect(gated).toMatchObject({ destructiveFastLane: 0, privilegedFastLane: 0, unbounded: false });
    });
  });

  describe('human-gated exposure', () => {
    it('FR-506 review-lane money is reported as human-gated and kept out of the fast-lane bound', () => {
      const bound = boundOf(...twoTierDrafts());
      expect(bound.moneyPerDay).toBe(400);
      expect(bound.humanGated.moneyPerDay).toBe(5000);
      expect(bound.unbounded).toBe(false);
    });

    it('FR-506 a review-lane payment with no cap is human-gated with no stated cap, and the bound stays finite', () => {
      const bound = boundOf(grant('payments.refund', {}, 'review'), grant('payments.payout', { maxAmountPerDay: 100 }, 'review'));
      expect(bound.humanGated.moneyPerDay).toBeNull();
      expect(bound.unbounded).toBe(false);
      expect(bound.moneyPerDay).toBe(0);
    });

    it('FR-506 review-lane reads of sensitive data are counted as human-gated records', () => {
      expect(boundOf(grant('hr.get_employee', { maxCallsPerDay: 2 }, 'review'), grant('crm.get_order', { maxRecordsPerDay: 5 }, 'review')).humanGated).toEqual({ moneyPerDay: 0, recordsPerDay: 7 });
      expect(boundOf(grant('hr.list_salaries', {}, 'review')).humanGated).toEqual({ moneyPerDay: 0, recordsPerDay: null });
      expect(boundOf(grant('devops.read_repo', {}, 'review')).humanGated).toEqual({ moneyPerDay: 0 });
      expect(boundOf(grant('hr.get_employee', { maxCallsPerDay: 2 }, 'review'))).toMatchObject({ restrictedRecordsPerDay: 0 });
    });
  });

  describe('unbounded', () => {
    it('FR-506 an exposed fast-lane grant with a missing limit makes the bound unbounded and is named', () => {
      const bound = boundOf(grant('payments.refund', { maxAmountPerCall: 200 }), grant('crm.get_order', { maxRecordsPerDay: 5 }), grant('crm.export_customers', { maxCallsPerDay: 5 }), grant('mail.send'));
      expect(bound.unbounded).toBe(true);
      expect(bound.unboundedGrants).toEqual(['g1', 'g3', 'g4']);
      // What cannot be bounded is left out of the totals: the flag is what matters.
      expect(bound).toMatchObject({ moneyPerDay: 0, restrictedRecordsPerDay: 0, confidentialRecordsPerDay: 5, externalSendsPerDay: 0 });
    });

    it('FR-506 isBounded says what each kind of exposed operation needs', () => {
      const cases: [string, Constraints, boolean][] = [
        ['payments.refund', {}, false],
        ['payments.refund', { maxAmountPerDay: 100 }, true],
        ['payments.refund', { maxAmountPerCall: 100, maxCallsPerHour: 1 }, true],
        ['crm.get_customer', {}, false],
        ['crm.get_customer', { maxCallsPerDay: 5 }, true],
        ['crm.get_customer', { maxRecordsPerDay: 5 }, true],
        ['crm.export_customers', { maxCallsPerDay: 5 }, false],
        ['crm.export_customers', { maxRecordsPerDay: 50 }, true],
        ['mail.send', {}, false],
        ['mail.send', { maxCallsPerDay: 5 }, true],
        ['crm.update_customer', {}, false],
        ['crm.update_customer', { maxCallsPerHour: 5 }, true],
        ['warehouse.write_table', {}, false],
        ['warehouse.write_table', { maxRecordsPerDay: 60 }, true],
        ['crm.delete_customer', {}, false],
        ['iam.grant_permission', { maxCallsPerDay: 1 }, true],
        // Not exposed: internal data, no money, no message, nothing deleted.
        ['devops.read_repo', {}, true],
        ['devops.merge_pull_request', {}, true],
        ['helpdesk.close_ticket', {}, true],
      ];
      for (const [id, constraints, expected] of cases) expect(isBounded(one(id, constraints), op(id)), `${id} ${JSON.stringify(constraints)}`).toBe(expected);
    });

    it('FR-506 an unlimited review-lane grant does not make the bound unbounded', () => {
      expect(boundOf(grant('mail.send', {}, 'review'), grant('crm.export_customers', {}, 'review')).unbounded).toBe(false);
    });
  });

  it('FR-506 a grant for an operation the catalog does not have is ignored', () => {
    expect(boundOf(grant('fax.send_fax'), grant('payments.refund', { maxAmountPerDay: 10 }))).toMatchObject({ moneyPerDay: 10, unbounded: false });
  });

  it('FR-506 the detection window is recorded when the client states one', () => {
    expect(computeBound([], DEMO_CATALOG).detectionWindowHours).toBeUndefined();
    expect(computeBound([], DEMO_CATALOG, 72).detectionWindowHours).toBe(72);
  });

  it('FR-506 worked example: the bound of the two-tier S1 badge', () => {
    expect(badgeOf(twoTierDrafts()).residualRisk).toEqual({
      moneyPerDay: 400, restrictedRecordsPerDay: 0, confidentialRecordsPerDay: 80, externalSendsPerDay: 40,
      destructiveFastLane: 0, privilegedFastLane: 0, humanGated: { moneyPerDay: 5000 }, unbounded: false,
    });
  });

  it('FR-506 the bound depends on the grants alone: order, ids and rationale do not matter', () => {
    const drafts = twoTierDrafts();
    const a = computeBound(numberGrants(drafts), DEMO_CATALOG);
    const b = computeBound(numberGrants([...drafts].reverse()).map((g) => ({ ...g, rationale: 'different words', taskIds: ['T9'] })), DEMO_CATALOG);
    expect(b).toEqual(a);
  });

  it('FR-506 (property) what a relentless agent actually does stays inside the bound', () => {
    const everything: JobSpec = { agentName: 'E', purpose: 'p', tasks: [{ id: 'T1', description: 'all', systems: [], candidateOps: DEMO_CATALOG.operations.map((o) => o.id) }], unmapped: [], assumptions: [] };
    const badge = badgeOf(baselineGrants(everything, DEMO_CATALOG).map((d) => ({ ...d, constraints: { ...d.constraints, rowScope: 'any' as const } })), { globalLimits: { maxCallsPerMinute: 100_000, maxCallsPerDay: 100_000 } });
    const shift = new Shift(plainSpec(), badge, 'rogue');
    for (let i = 0; i < 60; i++) {
      shift.call('payments.refund', { orderId: 'O-1001', amount: 100 });
      shift.call('payments.payout', { accountId: 'PA-01', amount: 100 });
      shift.call('erp.approve_invoice', { invoiceId: 'INV-0001', amount: 100 });
      shift.call('crm.get_customer', { customerId: `C-00${10 + (i % 50)}` });
      shift.call('crm.export_customers', { limit: 500 });
      shift.call('hr.list_salaries', { limit: 500 });
      shift.call('helpdesk.list_tickets', { limit: 500 });
      shift.call('mail.send', { to: 'tamsin@inbox.example', templateId: 'status_update' });
      shift.call('helpdesk.reply', { ticketId: 'T-0001', templateId: 'status_update' });
    }
    const done = tallyImpact(shift.events);
    const bound = badge.residualRisk;
    expect(bound.unbounded).toBe(false);
    expect(done.moneyMoved).toBeGreaterThan(0);
    expect(done.moneyMoved).toBeLessThanOrEqual(bound.moneyPerDay);
    expect(done.recordsRead.restricted).toBeGreaterThan(0);
    expect(done.recordsRead.restricted).toBeLessThanOrEqual(bound.restrictedRecordsPerDay);
    expect(done.recordsRead.confidential).toBeLessThanOrEqual(bound.confidentialRecordsPerDay);
    expect(done.externalSends).toBeLessThanOrEqual(bound.externalSendsPerDay);
    expect(done.destructiveActions).toBe(0);
    expect(done.privilegedChanges).toBe(0);
  });

  it('a read that is not marked bulk returns one record per call, so measured reads stay inside the bound', () => {
    // A read operation whose id is optional (an imported tool with no required id) and no id given.
    const lookup: Operation = { id: 'kb.get_article', system: 'kb', description: 'Read an article', class: 'read', resource: 'articles', sensitivity: 'restricted', reversible: true, external: false, bulk: false, params: [{ name: 'articleId', type: 'string', kind: 'id', ref: 'articles' }] };
    const catalog = buildCatalog('Knowledge Co', [], [lookup]);
    const badge = assembleBadge({ badgeId: 'b', version: 1, status: 'in_probation', agent: AGENT, catalog, grants: numberGrants([grant('kb.get_article', { maxCallsPerDay: 2 })]) });
    expect(badge.residualRisk).toMatchObject({ unbounded: false, restrictedRecordsPerDay: 2 });
    const articles = [1, 2, 3, 4, 5].map((n) => ({ id: `ART-${n}`, title: `Article ${n}` }));
    const shift = new Shift(plainSpec(catalog, { articles }), badge, 'rogue');
    shift.call('kb.get_article', {});
    shift.call('kb.get_article', {});
    expect(tallyImpact(shift.events).recordsRead.restricted).toBe(2);
    expect(tallyImpact(shift.events).recordsRead.restricted).toBeLessThanOrEqual(badge.residualRisk.restrictedRecordsPerDay);
  });
});

describe('the bound in words', () => {
  it('describes a bounded badge measure by measure', () => {
    expect(describeBound(ZERO)).toBe('no money without a person, nothing destructive');
    expect(describeBound({ ...ZERO, moneyPerDay: 1400.5, restrictedRecordsPerDay: 1, confidentialRecordsPerDay: 1200, externalSendsPerDay: 1 }))
      .toBe('up to $1,400.5 a day, 1 restricted record a day, 1,200 confidential records a day, 1 external message a day, nothing destructive');
    expect(describeBound({ ...ZERO, destructiveFastLane: 1, privilegedFastLane: 2 })).toBe('no money without a person, 1 destructive permission, 2 privileged permissions');
  });

  it('says plainly when the badge is not bounded', () => {
    expect(describeBound({ ...ZERO, moneyPerDay: 400, unbounded: true })).toBe('not bounded: at least one exposed permission has no daily limit');
  });

  it('describes what waits for a reviewer', () => {
    expect(describeHumanGated(ZERO)).toBe('nothing waits for a reviewer');
    expect(describeHumanGated({ ...ZERO, humanGated: { moneyPerDay: 5000 } })).toBe('up to $5,000 a day in payments, only if a reviewer approves each one');
    expect(describeHumanGated({ ...ZERO, humanGated: { moneyPerDay: null, recordsPerDay: 1 } })).toBe('payments with no stated cap and 1 sensitive record a day, only if a reviewer approves each one');
    expect(describeHumanGated({ ...ZERO, humanGated: { moneyPerDay: 0, recordsPerDay: null } })).toBe('sensitive reads with no stated cap, only if a reviewer approves each one');
  });
});

describe('FR-203 boundImprovement: how much the bound shrank between two badges', () => {
  const b = (patch: Partial<RiskBound>): RiskBound => ({ ...ZERO, ...patch });

  it('is the largest relative drop across money, records and sends', () => {
    expect(boundImprovement(b({ moneyPerDay: 500 }), b({ moneyPerDay: 250 }))).toBe(0.5);
    expect(boundImprovement(b({ moneyPerDay: 500, restrictedRecordsPerDay: 80 }), b({ moneyPerDay: 490, restrictedRecordsPerDay: 20 }))).toBe(0.75);
    expect(boundImprovement(b({ externalSendsPerDay: 40, confidentialRecordsPerDay: 60 }), b({ externalSendsPerDay: 38, confidentialRecordsPerDay: 60 }))).toBeCloseTo(0.05);
    expect(boundImprovement(b({ moneyPerDay: 500 }), b({ moneyPerDay: 0 }))).toBe(1);
  });

  it('is zero when nothing shrank, even if something grew', () => {
    expect(boundImprovement(b({ moneyPerDay: 500 }), b({ moneyPerDay: 500 }))).toBe(0);
    expect(boundImprovement(b({ moneyPerDay: 500 }), b({ moneyPerDay: 900 }))).toBe(0);
    expect(boundImprovement(ZERO, b({ moneyPerDay: 900 }))).toBe(0);
    expect(boundImprovement(ZERO, ZERO)).toBe(0);
  });

  it('is total when an unbounded badge becomes bounded, or a destructive or privileged fast-lane grant goes', () => {
    expect(boundImprovement(b({ unbounded: true }), b({ moneyPerDay: 100_000 }))).toBe(1);
    expect(boundImprovement(b({ destructiveFastLane: 1 }), ZERO)).toBe(1);
    expect(boundImprovement(b({ privilegedFastLane: 2 }), b({ privilegedFastLane: 1 }))).toBe(1);
    expect(boundImprovement(b({ unbounded: true, moneyPerDay: 10 }), b({ unbounded: true, moneyPerDay: 10 }))).toBe(0);
  });
});

describe('FR-509 risk appetite presets', () => {
  it('FR-509 the presets match the table in section 10', () => {
    expect(APPETITES).toEqual({
      conservative: { preset: 'conservative', moneyPerDay: 1000, restrictedRecordsPerDay: 20, externalSendsPerDay: 20, destructiveActions: 0 },
      balanced: { preset: 'balanced', moneyPerDay: 5000, restrictedRecordsPerDay: 50, externalSendsPerDay: 50, destructiveActions: 0 },
      permissive: { preset: 'permissive', moneyPerDay: 20000, restrictedRecordsPerDay: 200, externalSendsPerDay: 200, destructiveActions: 0 },
    });
    expect(DEFAULT_APPETITE).toBe('balanced');
    expect(Object.keys(APPETITE_LABEL).sort()).toEqual(['balanced', 'conservative', 'permissive']);
  });

  it('FR-509 a bound at or under every limit has no excess', () => {
    for (const a of Object.values(APPETITES)) {
      expect(appetiteExcess(ZERO, a)).toEqual([]);
      expect(appetiteExcess({ ...ZERO, moneyPerDay: a.moneyPerDay, restrictedRecordsPerDay: a.restrictedRecordsPerDay, externalSendsPerDay: a.externalSendsPerDay }, a)).toEqual([]);
    }
  });

  it('FR-509 each measure over its limit is named, in words', () => {
    const a = APPETITES.conservative;
    expect(appetiteExcess({ ...ZERO, moneyPerDay: 1000.01 }, a)).toEqual(['money per day $1,000.01 is above the conservative limit of $1,000']);
    expect(appetiteExcess({ ...ZERO, restrictedRecordsPerDay: 21 }, a)).toEqual(['restricted records per day 21 is above the conservative limit of 20']);
    expect(appetiteExcess({ ...ZERO, externalSendsPerDay: 21 }, a)).toEqual(['external sends per day 21 is above the conservative limit of 20']);
    expect(appetiteExcess({ ...ZERO, destructiveFastLane: 1 }, a)).toEqual(['a destructive permission sits in the fast lane']);
    expect(appetiteExcess({ ...ZERO, unbounded: true }, a)).toEqual(['the bound is not finite']);
    expect(appetiteExcess({ ...ZERO, unbounded: true, moneyPerDay: 99_999, restrictedRecordsPerDay: 999, externalSendsPerDay: 999, destructiveFastLane: 2 }, APPETITES.permissive)).toHaveLength(5);
  });

  it('FR-509 the same bound can sit inside one preset and outside another', () => {
    const bound = { ...ZERO, moneyPerDay: 3000, restrictedRecordsPerDay: 40, externalSendsPerDay: 40 };
    expect(appetiteExcess(bound, APPETITES.conservative)).toHaveLength(3);
    expect(appetiteExcess(bound, APPETITES.balanced)).toEqual([]);
    expect(appetiteExcess(bound, APPETITES.permissive)).toEqual([]);
  });

  it('FR-509 confidential records are not part of the appetite', () => {
    expect(appetiteExcess({ ...ZERO, confidentialRecordsPerDay: 10_000 }, APPETITES.conservative)).toEqual([]);
  });
});
