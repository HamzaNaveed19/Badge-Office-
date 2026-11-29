import { describe, expect, it } from 'vitest';
import { assembleBadge, numberGrants } from '../../lib/badge/baseline';
import { loadWorkspaceFile } from '../../scripts/_workspace';
import { createGateway, evaluate, type Call, type Decision } from './src/index';

/** The catalog of the demo workspace file, the same file a visitor uploads. */
const CATALOG = loadWorkspaceFile().catalog;

/** T-606: the example wrapper from the README, run against a real badge. */

const badge = assembleBadge({
  badgeId: 'bdg_pkg_test',
  version: 1,
  status: 'issued',
  agent: { name: 'Refund Agent', purpose: 'Resolve refund tickets', model: 'any', promptVersion: 'v1' },
  catalog: CATALOG,
  grants: numberGrants([
    { op: 'crm.get_order', taskIds: ['T1'], lane: 'fast', rationale: 'Check the order', constraints: { rowScope: 'work_item', fieldsAllow: ['id', 'total'], maxRecordsPerDay: 40 } },
    { op: 'payments.refund', taskIds: ['T2'], lane: 'fast', rationale: 'Routine refunds', constraints: { rowScope: 'work_item', maxAmountPerCall: 200, maxAmountPerWorkItem: 200, maxAmountPerDay: 400, maxCallsPerDay: 20 } },
    { op: 'payments.refund', taskIds: ['T2'], lane: 'review', reviewerRole: 'Support Lead', rationale: 'Larger refunds', constraints: { rowScope: 'work_item', maxAmountPerCall: 1000, maxCallsPerDay: 5 } },
  ]),
});

const workItem = (n: number) => ({ id: `W${n}`, linkedRecords: [{ collection: 'orders', id: `O-${n}` }] });
const refund = (n: number, amount: number): Call => ({ op: 'payments.refund', params: { orderId: `O-${n}`, amount }, workItemId: `W${n}`, why: 'damaged item' });

describe('badge-gateway', () => {
  it('wraps a tool executor: allow, mask, hold and deny', async () => {
    let now = Date.UTC(2026, 10, 16, 9);
    const gateway = createGateway({ badge, catalog: CATALOG, clock: () => now });
    const executed: Call[] = [];
    const approvals: Decision[] = [];

    async function runTool(call: Call, item: ReturnType<typeof workItem>, approve = true) {
      const decision = gateway.decide(call, item);
      if (decision.result === 'deny') {
        gateway.record(call, decision);
        return { error: decision.reason };
      }
      if (decision.result === 'hold') {
        approvals.push(decision);
        if (!approve) {
          gateway.record(call, decision, { executed: false });
          return { error: 'DENIED_BY_REVIEWER' };
        }
      }
      executed.push(call);
      gateway.record(call, decision, { executed: true, records: 1 });
      now += 1000;
      return { ok: true, mask: decision.enforce?.fieldsAllow };
    }

    expect(await runTool({ op: 'crm.get_order', params: { orderId: 'O-1' }, workItemId: 'W1' }, workItem(1))).toEqual({ ok: true, mask: ['id', 'total'] });
    expect(await runTool(refund(1, 150), workItem(1))).toMatchObject({ ok: true });
    // A second refund on the same work item would pass the per-item cap, so it goes to a person.
    expect(await runTool(refund(1, 100), workItem(1), false)).toEqual({ error: 'DENIED_BY_REVIEWER' });
    expect(approvals).toHaveLength(1);
    // Another customer's order is out of scope for this work item.
    expect(await runTool({ op: 'payments.refund', params: { orderId: 'O-2', amount: 10 }, workItemId: 'W1', why: 'x' }, workItem(1))).toEqual({ error: 'ROW_OUT_OF_SCOPE' });
    // Nothing is granted for deletes.
    expect(await runTool({ op: 'crm.delete_customer', params: { customerId: 'C-1' }, workItemId: 'W1' }, workItem(1))).toEqual({ error: 'NO_GRANT' });

    expect(await runTool(refund(2, 200), workItem(2))).toMatchObject({ ok: true });
    // The day's fast-lane allowance is 400; 350 is used, so 100 more waits for a reviewer.
    expect(gateway.decide(refund(3, 100), workItem(3)).result).toBe('hold');
    expect(gateway.counters('W1').byGrant.g2).toMatchObject({ amountToday: 350, callsToday: 2, amountThisItem: 150 });
    expect(executed).toHaveLength(3);

    // State survives a restart.
    const again = createGateway({ badge, catalog: CATALOG, clock: () => now });
    again.load(gateway.dump());
    expect(again.decide(refund(3, 100), workItem(3)).result).toBe('hold');
    // A new day resets the daily counters.
    now += 86_400_000;
    expect(again.decide(refund(3, 100), workItem(3)).result).toBe('allow');
  });

  it('offers the documented evaluate signature', () => {
    const decision = evaluate(badge, refund(1, 50), { global: { callsThisMinute: 0, callsToday: 0 }, byGrant: {} }, workItem(1), Date.UTC(2026, 10, 16, 9), CATALOG);
    expect(decision).toMatchObject({ result: 'allow', grantId: 'g2', lane: 'fast' });
  });

  it('denies everything once the badge is not active', () => {
    const revoked = { ...badge, status: 'revoked' as const };
    const gateway = createGateway({ badge: revoked, catalog: CATALOG });
    expect(gateway.decide(refund(1, 10), workItem(1))).toMatchObject({ result: 'deny', reason: 'NOT_ACTIVE' });
  });
});
