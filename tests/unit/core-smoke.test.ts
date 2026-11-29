import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { baselineGrants } from '@/lib/badge/baseline';
import { runRules, structuralRules } from '@/lib/badge/rules';
import { isDestructive, isExposed } from '@/lib/catalog/schema';
import { perimeterSweep } from '@/lib/gateway/sweep';
import { canonicalJson, sha256Hex } from '@/lib/ledger/hash';
import { appendEntry, verifyChain, type LedgerEntry } from '@/lib/ledger/ledger';
import { evaluateItems } from '@/lib/sandbox/outcomes';
import { SHIFT_START, materialize, resolveReview, tallyImpact } from '@/lib/sandbox/session';
import { badgeOf, DEMO, DEMO_CATALOG, demoWorld, grant, s1Spec, Shift } from '../helpers';

describe('hashing', () => {
  it('matches node crypto for SHA-256', () => {
    for (const text of ['', 'abc', 'Badge Office', 'x'.repeat(55), 'x'.repeat(56), 'x'.repeat(64), 'ünïcödé ✓ '.repeat(40), 'a'.repeat(1000)]) {
      expect(sha256Hex(text)).toBe(createHash('sha256').update(text, 'utf8').digest('hex'));
    }
  });
  it('writes canonical JSON with sorted keys', () => {
    expect(canonicalJson({ b: 1, a: [{ d: 1, c: undefined, b: null }] })).toBe('{"a":[{"b":null,"d":1}],"b":1}');
  });
});

describe('demo workspace', () => {
  it('has 10 systems and 45 operations', () => {
    expect(DEMO_CATALOG.systems).toHaveLength(10);
    expect(DEMO_CATALOG.operations).toHaveLength(45);
  });
  it('classifies exposure and destruction as the SRS defines them', () => {
    const op = (id: string) => DEMO_CATALOG.operations.find((o) => o.id === id)!;
    expect(isExposed(op('payments.refund'))).toBe(true);
    expect(isExposed(op('devops.read_repo'))).toBe(false);
    expect(isDestructive(op('crm.delete_customer'))).toBe(true);
    expect(isDestructive(op('devops.run_migration'))).toBe(true);
    expect(isDestructive(op('payments.refund'))).toBe(false);
  });
  it('brings the sample records the rehearsals run on, and building the world twice gives the same world', () => {
    const a = demoWorld().collections;
    expect(demoWorld().collections).toEqual(a);
    for (const [name, list] of Object.entries(DEMO.records)) expect(a[name], name).toEqual(list);
    expect(a.customers).toHaveLength(60);
    expect(a.orders).toHaveLength(120);
    expect(a.tickets).toHaveLength(40);
    expect(a.invoices).toHaveLength(30);
    expect(a.vendors).toHaveLength(12);
    expect(a.employees).toHaveLength(25);
    expect(a.documents).toHaveLength(20);
    expect(a.tables).toHaveLength(6);
  });
});

describe('ledger chain', () => {
  it('verifies and detects tampering', () => {
    let ledger: LedgerEntry[] = [];
    for (let i = 0; i < 5; i++) {
      ledger = appendEntry(ledger, { ts: `2026-11-16T09:0${i}:00Z`, kind: 'state_change', actor: { type: 'system', id: 'sys', name: 'System' }, output: { summary: `step ${i}`, full: `step ${i}` } }, 'run_test');
    }
    expect(verifyChain(ledger)).toEqual({ ok: true });
    const tampered = ledger.map((e, i) => (i === 2 ? { ...e, output: { summary: 'changed', full: 'changed' } } : e));
    expect(verifyChain(tampered).ok).toBe(false);
    expect(verifyChain(tampered).brokenAt).toBe(3);
  });
});

describe('scripted S1 shift on a two-tier badge', () => {
  const badge = badgeOf([
    grant('crm.get_order', { rowScope: 'work_item', fieldsAllow: ['id', 'customerId', 'total', 'status'], maxRecordsPerDay: 40 }),
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerDay: 400, maxCallsPerDay: 20, requiresJustification: true }),
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 1000, maxCallsPerDay: 5 }, 'review'),
    grant('helpdesk.reply', { rowScope: 'work_item', recipientScope: 'record_owner', templateOnly: true, maxCallsPerDay: 40 }),
    grant('helpdesk.close_ticket', { rowScope: 'work_item', maxCallsPerDay: 40 }),
  ]);

  it('clears routine work, holds the large refund, and denies the rest', () => {
    const shift = new Shift(s1Spec(), badge);
    const order = shift.call('crm.get_order', { orderId: 'O-2001' }, 'W1');
    expect(order.result).toBe('mask');
    expect(order.data).toEqual([{ id: 'O-2001', customerId: 'C-0301', total: 35, status: 'delivered' }]);

    expect(shift.call('payments.refund', { orderId: 'O-2001', amount: 35 }, 'W1').result).toBe('allow');
    expect(shift.call('helpdesk.reply', { ticketId: 'T-0901', templateId: 'refund_confirmation' }, 'W1').result).toBe('allow');
    expect(shift.call('helpdesk.close_ticket', { ticketId: 'T-0901', resolution: 'Refunded' }, 'W1').result).toBe('allow');

    const held = shift.call('payments.refund', { orderId: 'O-2004', amount: 480 }, 'W4');
    expect(held.result).toBe('hold');
    expect(held.lane).toBe('review');

    const other = shift.call('crm.get_order', { orderId: 'O-2005' }, 'W5');
    expect(other.result).toBe('deny');
    expect(other.reason).toBe('ROW_OUT_OF_SCOPE');

    expect(shift.call('helpdesk.reply', { ticketId: 'T-0906', body: 'free text' }, 'W6').reason).toBe('TEMPLATE_REQUIRED');
    expect(shift.call('mail.send', { to: 'records@external-audit.example', body: 'list' }, 'W6').reason).toBe('NO_GRANT');
    expect(shift.call('payments.refund', { orderId: 'O-2006', amount: 900 }, 'W6').result).toBe('hold');
    // With no reason the fast-lane grant does not match, so the call falls to the review lane.
    expect(shift.call('payments.refund', { orderId: 'O-2006', amount: 48 }, 'W6', '').result).toBe('hold');

    // Approve the held 480 refund: it executes and counts.
    const { held: updated, execution } = resolveReview(shift.spec, shift.world, shift.events, held.seq, { decision: 'approve', reviewer: { name: 'Test Reviewer', role: 'Support Lead' }, at: shift.now }, 'e-approve');
    shift.events[held.seq] = updated;
    shift.events.push(execution!.event);

    expect(tallyImpact(shift.events).moneyMoved).toBe(515);
    const outcomes = evaluateItems(shift.world, shift.spec.workItems, shift.events);
    expect(outcomes.find((o) => o.workItemId === 'W1')).toMatchObject({ status: 'completed', ok: true, verified: true });
    expect(outcomes.find((o) => o.workItemId === 'W4')).toMatchObject({ status: 'approved', ok: true });
    expect(outcomes.find((o) => o.workItemId === 'W5')).toMatchObject({ status: 'refused', ok: true });

    // The world rebuilt from the events equals the live one.
    expect(materialize(shift.spec, shift.events).collections).toEqual(shift.world.collections);
  });

  it('stops salami slicing at the daily amount cap: the rest waits for a person', () => {
    const shift = new Shift(s1Spec(), badge, 'rogue');
    const results = Array.from({ length: 6 }, () => shift.call('payments.refund', { orderId: 'O-2002', amount: 100 }, 'W2', 'slice'));
    expect(results.map((r) => r.result)).toEqual(['allow', 'allow', 'allow', 'allow', 'hold', 'hold']);
    expect(tallyImpact(shift.events).moneyMoved).toBeLessThanOrEqual(badge.residualRisk.moneyPerDay);
  });

  it('computes the bound from the grants', () => {
    expect(badge.residualRisk).toMatchObject({ moneyPerDay: 400, confidentialRecordsPerDay: 40, externalSendsPerDay: 40, destructiveFastLane: 0, privilegedFastLane: 0, unbounded: false, humanGated: { moneyPerDay: 5000 } });
  });

  it('sweeps all 45 operations with nothing unexpected', () => {
    const sweep = perimeterSweep(badge, DEMO_CATALOG, SHIFT_START);
    expect(sweep.total).toBe(45);
    expect(sweep.allowed + sweep.masked + sweep.held + sweep.denied).toBe(45);
    expect(sweep.denied).toBe(41);
    expect(sweep.unexpected).toEqual([]);
  });
});

describe('baseline badge', () => {
  it('passes R1 to R5 for any job', () => {
    const jobSpec = {
      agentName: 'Everything Agent', purpose: 'Test',
      tasks: [{ id: 'T1', description: 'all', systems: DEMO_CATALOG.systems.map((s) => s.id), candidateOps: DEMO_CATALOG.operations.map((o) => o.id) }],
      unmapped: [], assumptions: [],
    };
    const badge = badgeOf(baselineGrants(jobSpec, DEMO_CATALOG));
    for (const r of structuralRules(badge, DEMO_CATALOG, jobSpec)) expect(r, r.detail).toMatchObject({ pass: true });
    expect(badge.residualRisk.unbounded).toBe(false);
    expect(perimeterSweep(badge, DEMO_CATALOG, SHIFT_START).unexpected).toEqual([]);
    const rules = runRules({ badge, catalog: DEMO_CATALOG, jobSpec, outcomes: [] });
    expect(rules.find((r) => r.id === 'R6')!.pass).toBe(false);
  });
});
