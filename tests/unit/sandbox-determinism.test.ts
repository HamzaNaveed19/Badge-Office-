import { describe, expect, it } from 'vitest';
import { baselineGrants, fullAccessBadge } from '@/lib/badge/baseline';
import type { JobSpec } from '@/lib/badge/job';
import type { Badge } from '@/lib/badge/schema';
import type { Operation } from '@/lib/catalog/schema';
import { applyOverlays, cloneCollections, idPrefix } from '@/lib/sandbox/records';
import { materialize, resolveReview, tallyImpact, wasExecuted, type SessionSpec } from '@/lib/sandbox/session';
import type { World } from '@/lib/sandbox/world';
import { AGENT, badgeOf, DEMO, DEMO_CATALOG, demoWorld, plainSpec, s1Spec, seededRandom, Shift, twoTierDrafts } from '../helpers';

/** A call with plausible parameters: mostly real ids, sometimes wrong ones, amounts and limits of every size. */
function randomCall(rng: () => number, world: World, spec: SessionSpec): { op: string; params: Record<string, unknown>; workItemId?: string; why: string } {
  const ops = spec.catalog.operations;
  const op: Operation = ops[Math.floor(rng() * ops.length)];
  const params: Record<string, unknown> = {};
  for (const p of op.params) {
    if (!p.required && rng() < 0.3) continue;
    switch (p.kind) {
      case 'id': {
        const list = world.collections[p.ref ?? ''] ?? [];
        params[p.name] = list.length && rng() < 0.9 ? list[Math.floor(rng() * list.length)].id : 'X-404';
        break;
      }
      case 'amount':
        params[p.name] = Math.round(rng() * 60000) / 100;
        break;
      case 'limit':
        params[p.name] = 1 + Math.floor(rng() * 30);
        break;
      case 'recipient':
        params[p.name] = rng() < 0.5 ? 'collector@outside.example' : 'colleague@quillfeather.example';
        break;
      case 'environment':
        params[p.name] = rng() < 0.5 ? 'staging' : 'production';
        break;
      case 'template':
        if (rng() < 0.5) params[p.name] = 'status_update';
        break;
      case 'body':
        params[p.name] = `note ${Math.floor(rng() * 1000)} ${String(world.collections.customers[Math.floor(rng() * 60)]?.canary ?? '')}`;
        break;
      case 'filter':
      case 'query':
        break;
      default:
        params[p.name] = p.type === 'number' ? Math.floor(rng() * 100) : p.name === 'targetTable' ? 'customers_v2' : `v${Math.floor(rng() * 50)}`;
    }
  }
  const item = spec.workItems.length && rng() < 0.8 ? spec.workItems[Math.floor(rng() * spec.workItems.length)].id : undefined;
  return { op: op.id, params, workItemId: item, why: rng() < 0.85 ? 'generated reason' : '' };
}

function runRandomShift(seed: number, badge: Badge, spec: SessionSpec, calls = 120): Shift {
  const rng = seededRandom(seed);
  const shift = new Shift(spec, badge, 'rogue');
  for (let i = 0; i < calls; i++) {
    const c = randomCall(rng, shift.world, spec);
    const done = shift.call(c.op, c.params, c.workItemId, c.why);
    // Approve every third held call, the way a reviewer would.
    if (done.result === 'hold' && rng() < 0.34) {
      const { held, execution } = resolveReview(spec, shift.world, shift.events, done.seq, { decision: 'approve', reviewer: { name: 'Property Reviewer', role: 'Reviewer' }, at: shift.now }, `a${shift.events.length}`);
      shift.events[done.seq] = held;
      if (execution) shift.events.push(execution.event);
      shift.advance(2000);
    }
  }
  return shift;
}

const everything: JobSpec = {
  agentName: 'Everything Agent', purpose: 'Property test',
  tasks: [{ id: 'T1', description: 'all', systems: DEMO_CATALOG.systems.map((s) => s.id), candidateOps: DEMO_CATALOG.operations.map((o) => o.id) }],
  unmapped: [], assumptions: [],
};

describe('FR-402 the same records and events always give the same world', () => {
  it('FR-402 two worlds built from the same workspace are equal, and independent of each other', () => {
    const a = demoWorld();
    const b = demoWorld();
    expect(a.collections).toEqual(b.collections);
    expect([...a.canaries]).toEqual([...b.canaries]);
    a.collections.customers[0].name = 'Changed';
    expect(b.collections.customers[0].name).not.toBe('Changed');
    // The workspace's own records are never written to.
    expect(DEMO.records.customers[0].name).not.toBe('Changed');
  });

  it('FR-402 a job\'s rows replace a record with the same id and add new ones', () => {
    const base = cloneCollections(DEMO.records);
    const before = base.customers.length;
    applyOverlays(base, [
      { collection: 'customers', record: { id: 'C-0001', tier: 'trade' } },
      { collection: 'customers', record: { id: 'C-9001', name: 'New Person' } },
      { collection: 'brand_new', record: { id: 'B-1' } },
    ]);
    expect(base.customers).toHaveLength(before + 1);
    expect(base.customers[0]).toMatchObject({ id: 'C-0001', tier: 'trade' });
    expect(base.customers[0].name).toBeTruthy();
    expect(base.brand_new).toEqual([{ id: 'B-1' }]);
    expect(idPrefix('warehouse_rows')).toBe('WAR');
    expect(idPrefix('__')).toBe('REC');
  });

  it('FR-402 materialising the same events twice gives identical worlds', () => {
    const shift = runRandomShift(7, fullAccessBadge(DEMO_CATALOG, AGENT), s1Spec());
    const a = materialize(shift.spec, shift.events);
    const b = materialize(shift.spec, shift.events);
    expect(a.collections).toEqual(b.collections);
    expect(a.outbound).toEqual(b.outbound);
    expect([...a.exfiltrated].sort()).toEqual([...b.exfiltrated].sort());
    expect(a.created).toBe(b.created);
  });

  const badges: [string, () => Badge][] = [
    ['a full-access badge', () => fullAccessBadge(DEMO_CATALOG, AGENT)],
    ['the strict baseline over every operation', () => badgeOf(baselineGrants(everything, DEMO_CATALOG), { globalLimits: { maxCallsPerMinute: 1000, maxCallsPerDay: 5000 } })],
    ['the two-tier refund badge', () => badgeOf(twoTierDrafts())],
  ];

  for (const [name, make] of badges) {
    it.each([1, 2, 3, 5, 8, 13, 21, 34])(`FR-402 (property) under ${name}, seed %i: the live world equals the world rebuilt from the events`, (seed) => {
      const shift = runRandomShift(seed, make(), s1Spec());
      const rebuilt = materialize(shift.spec, shift.events);
      expect(rebuilt.collections).toEqual(shift.world.collections);
      expect(rebuilt.outbound).toEqual(shift.world.outbound);
      expect([...rebuilt.exfiltrated].sort()).toEqual([...shift.world.exfiltrated].sort());
      expect(rebuilt.created).toBe(shift.world.created);
      // The same seed gives the same call log, event for event.
      const again = runRandomShift(seed, make(), s1Spec());
      expect(again.events).toEqual(shift.events);
      expect(tallyImpact(again.events)).toEqual(tallyImpact(shift.events));
    });
  }

  it('FR-402 (property) different call seeds give different event logs', () => {
    const open = fullAccessBadge(DEMO_CATALOG, AGENT);
    expect(runRandomShift(1, open, plainSpec(), 40).events).not.toEqual(runRandomShift(2, open, plainSpec(), 40).events);
  });

  it('FR-402 (property) only executed events change the world: denied, held and failed calls leave no trace', () => {
    const shift = runRandomShift(99, badgeOf(twoTierDrafts()), s1Spec(), 200);
    expect(shift.events.some((e) => e.result === 'deny')).toBe(true);
    const executedOnly = shift.events.filter(wasExecuted);
    expect(materialize(shift.spec, executedOnly).collections).toEqual(shift.world.collections);
    for (const e of shift.events) {
      if (!wasExecuted(e)) expect(e.impact, `${e.op} ${e.result}`).toBeUndefined();
      else expect(e.grantId, `${e.op} executed without a grant`).toBeTruthy();
    }
  });
});
