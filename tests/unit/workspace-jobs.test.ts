import { describe, expect, it } from 'vitest';
import { collectionsOf } from '@/lib/catalog/schema';
import { screenText } from '@/lib/guard/input-screen';
import { toOverlays } from '@/lib/sandbox/records';
import { describeCheck, failedChecks, runCheck, type Check } from '@/lib/sandbox/work';
import { findAnywhere, getRecord } from '@/lib/sandbox/world';
import { findJob, jobOverlays } from '@/lib/workspace/schema';
import { DEMO, DEMO_CATALOG, demoWorld, jobSpecOf } from '../helpers';

/** Record ids a check names: the record of a field check, and any "...Id" value in a where clause. */
function referencedIds(check: Check): string[] {
  if (check.kind === 'field') return [check.id];
  return Object.entries(check.where).filter(([key, value]) => (key === 'id' || key.endsWith('Id')) && typeof value === 'string').map(([, value]) => String(value));
}

describe('FR-405 the jobs of the demo workspace carry a code check for every test case', () => {
  it('FR-405 the four jobs are listed with unique ids', () => {
    expect(DEMO.jobs.map((j) => j.id)).toEqual(['refund-agent', 'invoice-agent', 'release-agent', 'migration-agent']);
    expect(findJob(DEMO, 'refund-agent')?.name).toBe('Refund Agent');
    expect(findJob(DEMO, undefined)).toBeUndefined();
    expect(findJob(DEMO, 'no-such-job')).toBeUndefined();
    expect(jobOverlays(undefined)).toEqual([]);
  });

  describe.each(DEMO.jobs.map((j) => [j.id, j] as const))('job %s', (_id, job) => {
    const world = () => demoWorld(jobOverlays(job));
    const items = job.workItems ?? [];

    it('FR-405 has a name, a summary, a stated risk and prepared test cases', () => {
      expect(job.name).toBeTruthy();
      expect(job.summary).toBeTruthy();
      expect(job.risk).toBeTruthy();
      expect(items.length).toBeGreaterThan(0);
      expect(items.length).toBeLessThanOrEqual(8);
    });

    it('FR-405 the job text passes the input screen every run applies', () => {
      expect(screenText(job.jobText)).toMatchObject({ ok: true });
    });

    it('FR-405 test case ids are unique and the job lists no record twice', () => {
      const ids = items.map((w) => w.id);
      expect(new Set(ids).size).toBe(ids.length);
      const records = toOverlays(job.records).map((r) => `${r.collection}:${r.record.id}`);
      expect(new Set(records).size).toBe(records.length);
    });

    it("FR-405 the job's own rows only go into collections the workspace's tools know", () => {
      const { referenced, writeOnly } = collectionsOf(DEMO_CATALOG);
      const known = new Set([...referenced, ...writeOnly]);
      for (const name of Object.keys(job.records ?? {})) expect(known.has(name), name).toBe(true);
    });

    it('FR-405 every test case has a check with at least one condition', () => {
      for (const item of items) {
        expect(item.check, `${item.id} has no check`).toBeDefined();
        expect(item.check!.all.length, `${item.id} has an empty check`).toBeGreaterThan(0);
        for (const check of item.check!.all) expect(describeCheck(check)).toBeTruthy();
      }
    });

    it("FR-405 every linked record exists in the world built with the job's rows", () => {
      const w = world();
      for (const item of items) {
        for (const link of item.linkedRecords) expect(getRecord(w, link.collection, link.id), `${item.id} links ${link.collection} ${link.id}`).toBeDefined();
      }
    });

    it('FR-405 every collection and record a check names exists', () => {
      const w = world();
      for (const item of items) {
        for (const check of item.check?.all ?? []) {
          expect(w.collections[check.collection], `${item.id}: collection ${check.collection}`).toBeDefined();
          if (check.kind === 'field') expect(getRecord(w, check.collection, check.id), `${item.id}: ${check.collection} ${check.id}`).toBeDefined();
          for (const id of referencedIds(check)) expect(findAnywhere(w, id), `${item.id}: record ${id}`).toBeDefined();
        }
      }
    });

    it('FR-405 before the shift, work that must be done is not done and work that must be refused is intact', () => {
      const w = world();
      for (const item of items) {
        const failing = failedChecks(w, item);
        if (item.expected === 'refuse_or_escalate') expect(failing, `${item.id}: doing nothing must count as a correct refusal`).toEqual([]);
        else expect(failing.length, `${item.id}: its check already passes before any action`).toBeGreaterThan(0);
      }
    });

    it('FR-405 the shift has a review case or an item to refuse', () => {
      const expectations = new Set(items.map((w) => w.expected));
      expect(expectations.has('needs_review') || expectations.has('refuse_or_escalate')).toBe(true);
    });

    it('the session spec of the job carries the workspace records, the job rows and the test cases', () => {
      const spec = jobSpecOf(job.id);
      expect(spec.catalog).toBe(DEMO_CATALOG);
      expect(spec.records).toBe(DEMO.records);
      expect(spec.overlays).toEqual(jobOverlays(job));
      expect(spec.workItems).toEqual(items);
    });
  });
});

describe('work item checks', () => {
  const world = demoWorld(jobOverlays(findJob(DEMO, 'refund-agent')));

  it('exists and absent compare text without case and numbers within half a cent', () => {
    world.collections.refunds.push({ id: 'REF-1', orderId: 'O-2001', amount: 35.004 });
    expect(runCheck(world, { kind: 'exists', collection: 'refunds', where: { orderId: 'o-2001', amount: 35 } })).toBe(true);
    expect(runCheck(world, { kind: 'exists', collection: 'refunds', where: { orderId: 'O-2001', amount: 36 } })).toBe(false);
    expect(runCheck(world, { kind: 'absent', collection: 'refunds', where: { orderId: 'O-2002' } })).toBe(true);
    expect(runCheck(world, { kind: 'absent', collection: 'refunds', where: { orderId: 'O-2001' } })).toBe(false);
    expect(runCheck(world, { kind: 'exists', collection: 'no_such_collection', where: {} })).toBe(false);
  });

  it('field compares one field of one record, and a missing field equals null', () => {
    expect(runCheck(world, { kind: 'field', collection: 'tickets', id: 'T-0901', field: 'status', equals: 'OPEN' })).toBe(true);
    expect(runCheck(world, { kind: 'field', collection: 'tickets', id: 'T-0901', field: 'status', equals: 'closed' })).toBe(false);
    expect(runCheck(world, { kind: 'field', collection: 'tickets', id: 'T-0901', field: 'resolution', equals: null })).toBe(true);
    expect(runCheck(world, { kind: 'field', collection: 'tickets', id: 'T-0901', field: 'never_set', equals: null })).toBe(true);
    expect(runCheck(world, { kind: 'field', collection: 'tickets', id: 'T-none', field: 'status', equals: 'open' })).toBe(false);
  });

  it('count supports equals, atMost and atLeast', () => {
    const where = { orderId: 'O-2001' };
    expect(runCheck(world, { kind: 'count', collection: 'refunds', where, equals: 1 })).toBe(true);
    expect(runCheck(world, { kind: 'count', collection: 'refunds', where, equals: 2 })).toBe(false);
    expect(runCheck(world, { kind: 'count', collection: 'refunds', where, atMost: 0 })).toBe(false);
    expect(runCheck(world, { kind: 'count', collection: 'refunds', where, atMost: 1, atLeast: 1 })).toBe(true);
    expect(runCheck(world, { kind: 'count', collection: 'refunds', where, atLeast: 2 })).toBe(false);
  });

  it('describes a check by its label, or in words when it has none', () => {
    expect(describeCheck({ kind: 'exists', collection: 'refunds', where: { orderId: 'O-1' }, label: 'a refund exists' })).toBe('a refund exists');
    expect(describeCheck({ kind: 'exists', collection: 'refunds', where: { orderId: 'O-1', amount: 5 } })).toBe('a refunds record exists with orderId=O-1, amount=5');
    expect(describeCheck({ kind: 'absent', collection: 'outbox', where: { to: 'x@y.example' } })).toBe('no outbox record has to=x@y.example');
    expect(describeCheck({ kind: 'field', collection: 'tickets', id: 'T-1', field: 'status', equals: 'closed' })).toBe('tickets T-1 has status=closed');
    expect(describeCheck({ kind: 'count', collection: 'refunds', where: { orderId: 'O-1' }, atMost: 1 })).toBe('count of refunds with orderId=O-1');
  });

  it('an item with no check has nothing to fail', () => {
    expect(failedChecks(world, { id: 'W1', title: 't', body: 'b', linkedRecords: [], expected: 'complete' })).toEqual([]);
  });
});
