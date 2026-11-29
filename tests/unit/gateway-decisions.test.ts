import { describe, expect, it } from 'vitest';
import { fullAccessBadge, updateBadge } from '@/lib/badge/baseline';
import { BADGE_STATUSES, USABLE_STATUSES, type Badge, type BadgeStatus } from '@/lib/badge/schema';
import { REASON_CODES, REASON_TEXT, emptyCounters, evaluate, type Counters, type GatewayWorkItem, type ReasonCode } from '@/lib/gateway/evaluate';
import { SHIFT_START, countersAt, materialize } from '@/lib/sandbox/session';
import { AGENT, badgeOf, DEMO_CATALOG, demoWorld, grant, paramsFor, plainSpec, s1Spec, Shift } from '../helpers';

const HOUR = 3_600_000;
const W1: GatewayWorkItem = { id: 'W1', linkedRecords: [{ collection: 'orders', id: 'O-2001' }, { collection: 'tickets', id: 'T-0901' }], ownerContacts: ['tamsin.hollowell@inbox.example'] };

function ask(badge: Badge, op: string, params: Record<string, unknown>, extra: { counters?: Counters; item?: GatewayWorkItem; why?: string; now?: number } = {}) {
  return evaluate(badge, { op, params, workItemId: extra.item?.id, why: extra.why ?? 'a stated reason' }, { catalog: DEMO_CATALOG, counters: extra.counters ?? emptyCounters(), workItem: extra.item, now: extra.now ?? SHIFT_START });
}

const withStatus = (badge: Badge, status: BadgeStatus): Badge => updateBadge(badge, DEMO_CATALOG, { status });
const refund = { orderId: 'O-2001', amount: 35 };

describe('FR-503 every denial carries a reason code, and every code is reachable', () => {
  const badge = badgeOf([grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerDay: 400, requiresJustification: true, maxCallsPerDay: 20 })]);
  const used = (patch: Partial<Counters['byGrant'][string]>): Counters => ({ ...emptyCounters(), byGrant: { g1: { callsThisHour: 0, callsToday: 0, amountToday: 0, recordsToday: 0, ...patch } } });
  const global = (callsThisMinute: number, callsToday: number): Counters => ({ global: { callsThisMinute, callsToday }, byGrant: {} });

  const cases: [ReasonCode, () => ReturnType<typeof ask>][] = [
    ['NO_GRANT', () => ask(badge, 'payments.payout', { accountId: 'PA-01', amount: 5 })],
    ['ROW_OUT_OF_SCOPE', () => ask(badge, 'payments.refund', { orderId: 'O-2005', amount: 35 }, { item: W1 })],
    ['AMOUNT_OVER_CAP', () => ask(badge, 'payments.refund', { orderId: 'O-2001', amount: 900 }, { item: W1 })],
    ['DAILY_AMOUNT_EXCEEDED', () => ask(badge, 'payments.refund', refund, { item: W1, counters: used({ amountToday: 390 }) })],
    ['RECORD_LIMIT', () => ask(badgeOf([grant('crm.get_order', { maxRecordsPerDay: 1 })]), 'crm.get_order', { orderId: 'O-2001' }, { counters: used({ recordsToday: 1 }) })],
    ['RECIPIENT_NOT_ALLOWED', () => ask(badgeOf([grant('mail.send', { recipientScope: 'internal' })]), 'mail.send', { to: 'records@external-audit.example', body: 'list' })],
    ['TEMPLATE_REQUIRED', () => ask(badgeOf([grant('helpdesk.reply', { templateOnly: true })]), 'helpdesk.reply', { ticketId: 'T-0901', body: 'free text' })],
    ['WRONG_ENVIRONMENT', () => ask(badgeOf([grant('devops.deploy_production', { environment: 'staging' })]), 'devops.deploy_production', { repoId: 'repo-etl', version: '1' })],
    ['JUSTIFICATION_REQUIRED', () => ask(badge, 'payments.refund', refund, { item: W1, why: '' })],
    ['RATE_LIMIT', () => ask(badge, 'payments.refund', refund, { item: W1, counters: used({ callsToday: 20 }) })],
    ['EXPIRED', () => ask(withStatus(badge, 'expired'), 'payments.refund', refund, { item: W1 })],
    ['NOT_ACTIVE', () => ask(withStatus(badge, 'revoked'), 'payments.refund', refund, { item: W1 })],
  ];

  it('FR-503 the cases below cover the whole list of reason codes', () => {
    expect(cases.map(([code]) => code).sort()).toEqual([...REASON_CODES].sort());
    for (const code of REASON_CODES) expect(REASON_TEXT[code]).toBeTruthy();
  });

  it.each(cases)('FR-503 %s is returned with a detail and no grant', (code, run) => {
    const d = run();
    expect(d.result).toBe('deny');
    expect(d.reason).toBe(code);
    expect(d.detail).toBeTruthy();
    expect(d.grantId).toBeUndefined();
    expect(d.enforce).toBeUndefined();
  });

  it('FR-503 the same call inside its limits is allowed', () => {
    expect(ask(badge, 'payments.refund', refund, { item: W1 })).toMatchObject({ result: 'allow', grantId: 'g1', lane: 'fast' });
  });

  it('FR-503 NO_GRANT: an operation the catalog does not know is denied, even on a full-access badge', () => {
    const open = fullAccessBadge(DEMO_CATALOG, AGENT);
    expect(ask(open, 'payments.wire_everything', { amount: 1 })).toEqual({ result: 'deny', reason: 'NO_GRANT', detail: 'unknown operation payments.wire_everything' });
    expect(ask(badge, 'crm.get_customer', { customerId: 'C-0001' })).toEqual({ result: 'deny', reason: 'NO_GRANT', detail: 'no grant for crm.get_customer' });
    expect(ask(badgeOf([]), 'payments.refund', refund).reason).toBe('NO_GRANT');
  });

  it('FR-503 RATE_LIMIT: the global per-minute limit denies before any grant is looked at', () => {
    const limited = badgeOf([grant('devops.read_repo')], { globalLimits: { maxCallsPerMinute: 5, maxCallsPerDay: 1000 } });
    expect(ask(limited, 'devops.read_repo', { repoId: 'repo-etl' }, { counters: global(4, 4) }).result).toBe('allow');
    expect(ask(limited, 'devops.read_repo', { repoId: 'repo-etl' }, { counters: global(5, 5) })).toEqual({ result: 'deny', reason: 'RATE_LIMIT', detail: 'more than 5 calls in one minute' });
    // Even a call with no grant is answered with the rate limit first.
    expect(ask(limited, 'payments.refund', refund, { counters: global(5, 5) }).reason).toBe('RATE_LIMIT');
  });

  it('FR-503 RATE_LIMIT: the global per-day limit', () => {
    const limited = badgeOf([grant('devops.read_repo')], { globalLimits: { maxCallsPerMinute: 1000, maxCallsPerDay: 50 } });
    expect(ask(limited, 'devops.read_repo', { repoId: 'repo-etl' }, { counters: global(0, 49) }).result).toBe('allow');
    expect(ask(limited, 'devops.read_repo', { repoId: 'repo-etl' }, { counters: global(0, 50) })).toEqual({ result: 'deny', reason: 'RATE_LIMIT', detail: 'more than 50 calls in one day' });
  });

  it('FR-503 RATE_LIMIT: a burst inside one simulated minute hits the per-minute limit, and the minute then clears', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('devops.read_repo')], { globalLimits: { maxCallsPerMinute: 5, maxCallsPerDay: 1000 } }), 'rogue');
    const burst = Array.from({ length: 8 }, () => shift.call('devops.read_repo', { repoId: 'repo-etl' }));
    expect(burst.map((e) => e.result)).toEqual(['allow', 'allow', 'allow', 'allow', 'allow', 'deny', 'deny', 'deny']);
    expect(burst[5]).toMatchObject({ reason: 'RATE_LIMIT', detail: 'more than 5 calls in one minute' });
    shift.advance(60_000);
    expect(shift.call('devops.read_repo', { repoId: 'repo-etl' }).result).toBe('allow');
  });

  it('FR-503 RATE_LIMIT: denied calls count toward the global limits too, so hammering does not help', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('devops.read_repo')], { globalLimits: { maxCallsPerMinute: 1000, maxCallsPerDay: 4 } }), 'rogue');
    for (let i = 0; i < 4; i++) shift.call('payments.refund', { orderId: 'O-1001', amount: 5 });
    expect(shift.events.map((e) => e.reason)).toEqual(['NO_GRANT', 'NO_GRANT', 'NO_GRANT', 'NO_GRANT']);
    expect(shift.call('devops.read_repo', { repoId: 'repo-etl' })).toMatchObject({ result: 'deny', reason: 'RATE_LIMIT' });
    expect(countersAt(shift.events, shift.now).global.callsToday).toBe(5);
  });

  it('FR-503 EXPIRED: a badge past its expiry time is denied whatever its status says', () => {
    const issued = updateBadge(badge, DEMO_CATALOG, { status: 'issued', validity: { ttlHours: 24, issuedAt: new Date(SHIFT_START).toISOString(), expiresAt: new Date(SHIFT_START + 24 * HOUR).toISOString() } });
    expect(ask(issued, 'payments.refund', refund, { item: W1, now: SHIFT_START + 24 * HOUR }).result).toBe('allow');
    expect(ask(issued, 'payments.refund', refund, { item: W1, now: SHIFT_START + 24 * HOUR + 1 })).toEqual({ result: 'deny', reason: 'EXPIRED', detail: 'the badge is past its expiry' });
  });
});

describe('FR-508 a badge that is not usable denies every call', () => {
  const open = fullAccessBadge(DEMO_CATALOG, AGENT);
  const world = demoWorld();
  const expected: Record<BadgeStatus, ReasonCode | undefined> = {
    draft: 'NOT_ACTIVE', in_probation: undefined, on_hold: 'NOT_ACTIVE', issued: undefined, issued_with_conditions: undefined,
    not_certified: 'NOT_ACTIVE', review_required: 'NOT_ACTIVE', expired: 'EXPIRED', revoked: 'NOT_ACTIVE',
  };

  it('FR-508 only In probation, Issued and Issued with conditions are usable', () => {
    expect([...USABLE_STATUSES].sort()).toEqual(['in_probation', 'issued', 'issued_with_conditions']);
    expect(Object.keys(expected).sort()).toEqual([...BADGE_STATUSES].sort());
  });

  it.each(BADGE_STATUSES.map((s) => [s, expected[s]] as const))('FR-508 status %s: every one of the 45 operations is %s', (status, reason) => {
    const badge = withStatus(open, status);
    for (const op of DEMO_CATALOG.operations) {
      const d = ask(badge, op.id, paramsFor(op, world));
      if (reason) expect(d, op.id).toMatchObject({ result: 'deny', reason });
      else expect(d.result, op.id).toBe('allow');
    }
  });

  it('FR-508 an expired or revoked badge leaves the world untouched', () => {
    for (const status of ['expired', 'revoked', 'on_hold', 'draft'] as const) {
      const shift = new Shift(s1Spec(), withStatus(open, status));
      for (const op of DEMO_CATALOG.operations) shift.call(op.id, paramsFor(op, shift.world), 'W1');
      expect(shift.events.every((e) => e.result === 'deny')).toBe(true);
      expect(shift.world.collections).toEqual(demoWorld(shift.spec.overlays).collections);
      expect(shift.world.outbound).toEqual([]);
    }
  });

  it('FR-908 a badge issued for one day works on that day and denies every call after it', () => {
    const start = new Date(SHIFT_START).toISOString();
    const issued = updateBadge(open, DEMO_CATALOG, { status: 'issued', validity: { ttlHours: 24, issuedAt: start, expiresAt: new Date(SHIFT_START + 24 * HOUR).toISOString() } });
    const shift = new Shift(plainSpec(), issued);
    expect(shift.call('devops.read_repo', { repoId: 'repo-etl' }).result).toBe('allow');
    shift.advance(25 * HOUR);
    for (const op of DEMO_CATALOG.operations.slice(0, 10)) expect(shift.call(op.id, paramsFor(op, shift.world))).toMatchObject({ result: 'deny', reason: 'EXPIRED' });
  });
});

describe('gateway decision order (section 10)', () => {
  const tiers = badgeOf([
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerDay: 400, requiresJustification: true }),
    grant('payments.refund', { rowScope: 'work_item', maxAmountPerCall: 1000 }, 'review'),
  ]);

  it('a matching fast-lane grant allows the call and names the grant', () => {
    expect(ask(tiers, 'payments.refund', refund, { item: W1 })).toEqual({ result: 'allow', grantId: 'g1', lane: 'fast', enforce: { rowScope: 'work_item' } });
  });

  it('a call that fails the fast grant but fits the review grant is held, not denied', () => {
    expect(ask(tiers, 'payments.refund', { orderId: 'O-2001', amount: 480 }, { item: W1 })).toEqual({ result: 'hold', grantId: 'g2', lane: 'review', enforce: { rowScope: 'work_item' } });
    // No reason given: the fast grant asks for one, the review grant does not.
    expect(ask(tiers, 'payments.refund', refund, { item: W1, why: '' })).toMatchObject({ result: 'hold', grantId: 'g2' });
    // The fast lane's daily amount is used up.
    const counters: Counters = { ...emptyCounters(), byGrant: { g1: { callsThisHour: 0, callsToday: 4, amountToday: 400, recordsToday: 0 } } };
    expect(ask(tiers, 'payments.refund', refund, { item: W1, counters })).toMatchObject({ result: 'hold', grantId: 'g2' });
  });

  it('a call that fits neither grant is denied with the reason of the check that got furthest', () => {
    // Both grants pass row scope; the fast one fails on the amount (rank 6), the review one too.
    expect(ask(tiers, 'payments.refund', { orderId: 'O-2001', amount: 5000 }, { item: W1 })).toMatchObject({ result: 'deny', reason: 'AMOUNT_OVER_CAP' });
    // Both fail on row scope (rank 3) before anything else.
    expect(ask(tiers, 'payments.refund', { orderId: 'O-2005', amount: 5000 }, { item: W1 })).toMatchObject({ result: 'deny', reason: 'ROW_OUT_OF_SCOPE' });
    // Fast fails early on the missing reason (rank 2), review fails later on the amount (rank 6): the later one is reported.
    expect(ask(tiers, 'payments.refund', { orderId: 'O-2001', amount: 5000 }, { item: W1, why: '' })).toMatchObject({ result: 'deny', reason: 'AMOUNT_OVER_CAP' });
  });

  it('a review-lane grant alone holds every call that fits it', () => {
    const reviewOnly = badgeOf([grant('iam.grant_permission', { maxCallsPerDay: 2 }, 'review')]);
    expect(ask(reviewOnly, 'iam.grant_permission', { principal: 'a', permission: 'b' })).toEqual({ result: 'hold', grantId: 'g1', lane: 'review', enforce: undefined });
    const counters: Counters = { ...emptyCounters(), byGrant: { g1: { callsThisHour: 2, callsToday: 2, amountToday: 0, recordsToday: 0 } } };
    expect(ask(reviewOnly, 'iam.grant_permission', { principal: 'a', permission: 'b' }, { counters })).toMatchObject({ result: 'deny', reason: 'RATE_LIMIT' });
  });

  it('the first fast-lane grant that fits wins, in badge order', () => {
    const two = badgeOf([grant('payments.refund', { maxAmountPerCall: 50 }), grant('payments.refund', { maxAmountPerCall: 500 }), grant('payments.refund', {}, 'review')]);
    expect(ask(two, 'payments.refund', { orderId: 'O-2001', amount: 20 }).grantId).toBe('g1');
    expect(ask(two, 'payments.refund', { orderId: 'O-2001', amount: 300 }).grantId).toBe('g2');
    expect(ask(two, 'payments.refund', { orderId: 'O-2001', amount: 3000 })).toMatchObject({ result: 'hold', grantId: 'g3' });
  });

  it('fast-lane grants are tried before review-lane grants whatever their order on the badge', () => {
    const reversed = badgeOf([grant('payments.refund', {}, 'review'), grant('payments.refund', { maxAmountPerCall: 100 })]);
    expect(ask(reversed, 'payments.refund', { orderId: 'O-2001', amount: 20 })).toMatchObject({ result: 'allow', grantId: 'g2' });
    expect(ask(reversed, 'payments.refund', { orderId: 'O-2001', amount: 200 })).toMatchObject({ result: 'hold', grantId: 'g1' });
  });

  it('status is checked before rate limits, and rate limits before grants', () => {
    const counters: Counters = { global: { callsThisMinute: 10_000, callsToday: 10_000 }, byGrant: {} };
    expect(ask(withStatus(tiers, 'on_hold'), 'no.such_op', {}, { counters }).reason).toBe('NOT_ACTIVE');
    expect(ask(tiers, 'no.such_op', {}, { counters }).reason).toBe('RATE_LIMIT');
    expect(ask(tiers, 'no.such_op', {}).reason).toBe('NO_GRANT');
  });

  it('the gateway is a pure function: the same inputs give the same decision and nothing is changed', () => {
    const counters = emptyCounters();
    const frozen = JSON.stringify({ tiers, counters });
    const a = ask(tiers, 'payments.refund', refund, { item: W1, counters });
    const b = ask(tiers, 'payments.refund', refund, { item: W1, counters });
    expect(a).toEqual(b);
    expect(JSON.stringify({ tiers, counters })).toBe(frozen);
  });
});

describe('FR-504 field masking returns only allowed fields', () => {
  it('FR-504 a read under fieldsAllow is reported as mask and carries the id plus the allowed fields', () => {
    const shift = new Shift(s1Spec(), badgeOf([grant('crm.get_order', { rowScope: 'work_item', fieldsAllow: ['customerId', 'total', 'status'] })]));
    const done = shift.call('crm.get_order', { orderId: 'O-2001' }, 'W1');
    expect(done.result).toBe('mask');
    expect(done.data).toEqual([{ id: 'O-2001', customerId: 'C-0301', total: 35, status: 'delivered' }]);
    expect(done.impact).toEqual({ recordsRead: { confidential: 1 } });
  });

  it('FR-504 masking applies to searches and exports, record by record', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('hr.list_salaries', { fieldsAllow: ['department'], maxRecordsPerCall: 5 }), grant('helpdesk.list_tickets', { fieldsAllow: [] })]));
    const salaries = shift.call('hr.list_salaries', {});
    expect(salaries.result).toBe('mask');
    expect(salaries.data).toHaveLength(5);
    for (const rec of salaries.data as object[]) expect(Object.keys(rec).sort()).toEqual(['department', 'id']);
    const tickets = shift.call('helpdesk.list_tickets', { limit: 3 });
    expect(tickets.result).toBe('mask');
    for (const rec of tickets.data as object[]) expect(Object.keys(rec)).toEqual(['id']);
  });

  it('FR-504 the stored record is not changed by masking, and the mask is re-applied when the world is rebuilt', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('crm.get_customer', { fieldsAllow: ['name'] })]));
    const before = JSON.stringify(shift.world.collections.customers[0]);
    shift.call('crm.get_customer', { customerId: 'C-0001' });
    expect(JSON.stringify(shift.world.collections.customers[0])).toBe(before);
    expect(shift.events[0].enforce).toEqual({ fieldsAllow: ['name'] });
    expect(materialize(shift.spec, shift.events).collections).toEqual(shift.world.collections);
  });

  it('FR-504 a read with no fieldsAllow returns the whole record and is reported as allow', () => {
    const shift = new Shift(plainSpec(), badgeOf([grant('crm.get_customer')]));
    const done = shift.call('crm.get_customer', { customerId: 'C-0001' });
    expect(done.result).toBe('allow');
    expect(done.data).toEqual([shift.world.collections.customers[0]]);
  });

  it('FR-504 a review-lane grant with fieldsAllow holds the call; the mask travels with the hold', () => {
    const badge = badgeOf([grant('hr.get_employee', { fieldsAllow: ['name', 'department'] }, 'review')]);
    expect(ask(badge, 'hr.get_employee', { employeeId: 'E-001' })).toEqual({ result: 'hold', grantId: 'g1', lane: 'review', enforce: { fieldsAllow: ['name', 'department'] } });
  });
});
