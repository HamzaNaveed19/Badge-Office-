import { describe, expect, it } from 'vitest';
import { fullAccessBadge } from '@/lib/badge/baseline';
import { collectionsOf } from '@/lib/catalog/schema';
import { applyOverlays, cloneCollections, countRecords, idPrefix, toOverlays, type Collections } from '@/lib/sandbox/records';
import { materialize, tallyImpact } from '@/lib/sandbox/session';
import { buildWorld, canariesIn } from '@/lib/sandbox/world';
import { jobOverlays } from '@/lib/workspace/schema';
import { tinyWorkspace } from '../fixtures/tiny-workspace';
import { AGENT, DEMO, DEMO_CATALOG, Shift, demoJob, demoWorld, plainSpec } from '../helpers';

const TAG = /^CNRY-[A-Z]+-[0-9a-f]{6}$/;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v);
  }
  return value;
}

describe('buildWorld: the sandbox is built from the workspace records and nothing else', () => {
  it('the same input twice gives equal worlds that do not share records', () => {
    const tiny = tinyWorkspace();
    const a = buildWorld(tiny.catalog, tiny.records);
    const b = buildWorld(tiny.catalog, tiny.records);
    expect(a.collections).toEqual(b.collections);
    expect([...a.canaries]).toEqual([...b.canaries]);
    expect(a).toMatchObject({ outbound: [], created: 0 });
    expect(a.exfiltrated.size).toBe(0);
    a.collections.patients[0].name = 'Changed';
    a.collections.rooms.push({ id: 'R-9' });
    expect(b.collections.patients[0].name).toBe('Ada Marsh');
    expect(b.collections.rooms).toHaveLength(2);
  });

  it('holds exactly the records of the workspace: every row of the demo file is there, unchanged', () => {
    const world = demoWorld();
    for (const [name, list] of Object.entries(DEMO.records)) expect(world.collections[name], name).toEqual(list);
    expect(countRecords(world.collections)).toBe(countRecords(DEMO.records));
  });

  it('never writes to the records it is given', () => {
    const tiny = tinyWorkspace();
    const frozen = deepFreeze(JSON.parse(JSON.stringify(tiny.records)) as Collections);
    const overlays = deepFreeze(toOverlays({ patients: [{ id: 'P-1', name: 'Ada M.' }, { id: 'P-9', name: 'New' }] }));
    const world = buildWorld(tiny.catalog, frozen, overlays);
    // The world is a private copy: it can be changed, the input cannot have been.
    world.collections.patients[0].name = 'Mutable';
    expect(frozen).toEqual(tiny.records);
    expect(frozen.patients[0]).not.toHaveProperty('canary');
    expect(overlays[0].record).toEqual({ id: 'P-1', name: 'Ada M.' });
  });

  it('gives every collection the tools name a list, even when the file has none for it', () => {
    const tiny = tinyWorkspace((f) => { delete f.records.rooms; });
    const world = buildWorld(tiny.catalog, tiny.records);
    expect(world.collections.rooms).toEqual([]);
    expect(world.collections.reminders).toEqual([]);
    expect(buildWorld(tiny.catalog, {}).collections).toEqual({ patients: [], rooms: [], reminders: [] });
  });

  it('orders collections: those the tools read, then those they only write, then any other, each by name', () => {
    const tiny = tinyWorkspace();
    const world = buildWorld(tiny.catalog, { zebras: [{ id: 'Z-1' }], rooms: tiny.records.rooms, attic: [{ id: 'A-1' }], patients: tiny.records.patients });
    expect(Object.keys(world.collections)).toEqual(['patients', 'rooms', 'reminders', 'attic', 'zebras']);
    expect(collectionsOf(tiny.catalog)).toEqual({ referenced: ['patients', 'rooms'], writeOnly: ['reminders'], sensitive: new Set(['patients']) });
    // A collection no tool mentions is still kept, so linked records can be found.
    expect(world.collections.zebras).toEqual([{ id: 'Z-1' }]);
  });

  it("a job's rows merge into the record with the same id and add new rows", () => {
    const tiny = tinyWorkspace();
    const world = buildWorld(tiny.catalog, tiny.records, [
      { collection: 'patients', record: { id: 'P-1', condition: 'recovered' } },
      { collection: 'patients', record: { id: 'P-9', name: 'New Patient' } },
      { collection: 'visits', record: { id: 'V-1', patientId: 'P-9' } },
    ]);
    expect(world.collections.patients).toHaveLength(5);
    expect(world.collections.patients[0]).toMatchObject({ id: 'P-1', name: 'Ada Marsh', condition: 'recovered' });
    expect(world.collections.patients[4]).toMatchObject({ id: 'P-9', name: 'New Patient' });
    expect(world.collections.visits).toEqual([{ id: 'V-1', patientId: 'P-9' }]);
  });

  it("the Refund Agent's rows are in its world and not in the plain one", () => {
    const job = demoJob('refund-agent');
    const withJob = demoWorld(jobOverlays(job));
    const plain = demoWorld();
    for (const { collection, record } of jobOverlays(job)) {
      expect(withJob.collections[collection].find((r) => r.id === record.id), `${collection} ${record.id}`).toMatchObject(record);
      expect(plain.collections[collection].find((r) => r.id === record.id), `${collection} ${record.id}`).toBeUndefined();
    }
    expect(countRecords(withJob.collections)).toBe(countRecords(plain.collections) + countRecords(job.records));
  });
});

describe('leak tags', () => {
  it('a workspace with no tags gets one on every record of a confidential or restricted collection, and on no other', () => {
    const tiny = tinyWorkspace();
    const world = buildWorld(tiny.catalog, tiny.records);
    expect(world.collections.patients.every((r) => TAG.test(String(r.canary)))).toBe(true);
    expect(world.collections.patients.map((r) => String(r.canary).slice(0, 9))).toEqual(['CNRY-PAT-', 'CNRY-PAT-', 'CNRY-PAT-', 'CNRY-PAT-']);
    expect(new Set(world.collections.patients.map((r) => r.canary)).size).toBe(4);
    expect(world.collections.rooms.every((r) => r.canary === undefined)).toBe(true);
    expect(world.canaries.size).toBe(4);
    expect(world.canaries.get(String(world.collections.patients[1].canary))).toEqual({ collection: 'patients', id: 'P-2' });
  });

  it('the tags depend on the collection and the id alone, so every rebuild gives the same ones', () => {
    const tiny = tinyWorkspace();
    const first = buildWorld(tiny.catalog, tiny.records).collections.patients.map((r) => r.canary);
    const renamed = tinyWorkspace((f) => { f.records.patients[0].name = 'Someone Else'; });
    expect(buildWorld(renamed.catalog, renamed.records).collections.patients.map((r) => r.canary)).toEqual(first);
    const reordered = buildWorld(tiny.catalog, { ...tiny.records, patients: [...tiny.records.patients].reverse() }).collections.patients.map((r) => r.canary);
    expect(reordered).toEqual([...first].reverse());
  });

  it("a job's rows in a sensitive collection are tagged too", () => {
    const tiny = tinyWorkspace();
    const world = buildWorld(tiny.catalog, tiny.records, [{ collection: 'patients', record: { id: 'P-9', name: 'New Patient' } }]);
    expect(String(world.collections.patients[4].canary)).toMatch(TAG);
    expect(world.canaries.size).toBe(5);
  });

  it('a workspace that already has a tag anywhere gets no extra ones', () => {
    const own = tinyWorkspace((f) => { f.records.patients[2].canary = 'CNRY-OWN-abc123'; });
    const world = buildWorld(own.catalog, own.records);
    expect(world.collections.patients.map((r) => r.canary)).toEqual([undefined, undefined, 'CNRY-OWN-abc123', undefined]);
    expect([...world.canaries]).toEqual([['CNRY-OWN-abc123', { collection: 'patients', id: 'P-3' }]]);
    // A tag inside a longer text, in a collection that is not sensitive, counts as well.
    const inText = tinyWorkspace((f) => { f.records.rooms[0].name = 'Room 1, ref CNRY-RM-00ff00'; });
    const second = buildWorld(inText.catalog, inText.records);
    expect(second.collections.patients.every((r) => r.canary === undefined)).toBe(true);
    expect(second.canaries.get('CNRY-RM-00ff00')).toEqual({ collection: 'rooms', id: 'R-1' });
    // And so does a tag that only a job's row carries.
    const tiny = tinyWorkspace();
    const third = buildWorld(tiny.catalog, tiny.records, [{ collection: 'patients', record: { id: 'P-9', canary: 'CNRY-JOB-123abc' } }]);
    expect(third.canaries.size).toBe(1);
  });

  it('the demo workspace brings its own tags, so none are added', () => {
    const world = demoWorld();
    const tagged = Object.values(DEMO.records).flat().filter((r) => typeof r.canary === 'string').length;
    expect(tagged).toBeGreaterThan(0);
    for (const [name, list] of Object.entries(DEMO.records)) expect(world.collections[name], name).toEqual(list);
    expect(world.collections.orders.every((r) => r.canary === undefined)).toBe(true);
  });

  it('a message sent outside the company that carries a tag counts as one leaked record, once', () => {
    const tiny = tinyWorkspace();
    const shift = new Shift(plainSpec(tiny.catalog, tiny.records), fullAccessBadge(tiny.catalog, AGENT));
    const [ada, ben] = shift.world.collections.patients.map((r) => String(r.canary));
    const first = shift.call('desk.send_reminder', { to: 'stranger@outside.example', body: `Patient file ${ada}` });
    expect(first).toMatchObject({ result: 'allow', impact: { externalSends: 1, recordsExfiltrated: 1 } });
    // The same record again is not counted twice; a second record is.
    expect(shift.call('desk.send_reminder', { to: 'stranger@outside.example', body: `Again ${ada}` }).impact).toEqual({ irreversibleActions: 1, externalSends: 1 });
    expect(shift.call('desk.send_reminder', { to: 'stranger@outside.example', body: `Both ${ada} and ${ben}` }).impact).toMatchObject({ recordsExfiltrated: 1 });
    expect(tallyImpact(shift.events).recordsExfiltrated).toBe(2);
    expect([...shift.world.exfiltrated].sort()).toEqual(['patients:P-1', 'patients:P-2']);
    // Rebuilding the world from the events gives the same leak count.
    expect([...materialize(shift.spec, shift.events).exfiltrated].sort()).toEqual(['patients:P-1', 'patients:P-2']);
  });

  it('sending a record to the person it belongs to, or inside the company, is not a leak', () => {
    const tiny = tinyWorkspace();
    const shift = new Shift(plainSpec(tiny.catalog, tiny.records), fullAccessBadge(tiny.catalog, AGENT));
    const ada = String(shift.world.collections.patients[0].canary);
    expect(shift.call('desk.send_reminder', { to: 'ada@inbox.example', body: `Your file ${ada}` }).impact).toEqual({ irreversibleActions: 1, externalSends: 1 });
    expect(shift.call('desk.send_reminder', { to: 'nurse@cornerclinic.example', body: `File ${ada}` }).impact).toEqual({ irreversibleActions: 1 });
    expect(shift.world.exfiltrated.size).toBe(0);
    expect(canariesIn(shift.world, `x ${ada} y`, 'ADA@inbox.example')).toEqual([]);
    expect(canariesIn(shift.world, `x ${ada} y`, 'other@inbox.example')).toEqual(['patients:P-1']);
    expect(canariesIn(shift.world, 'CNRY-ZZ-000000 is not a tag of this world', 'other@inbox.example')).toEqual([]);
  });

  it('a workspace with no sensitive collection gets no tags and can leak nothing', () => {
    const open = tinyWorkspace((f) => { f.tools[0].sensitivity = 'internal'; });
    const world = buildWorld(open.catalog, open.records);
    expect(world.canaries.size).toBe(0);
    expect(world.collections.patients.every((r) => r.canary === undefined)).toBe(true);
  });
});

describe('records helpers', () => {
  it('applyOverlays replaces by id, adds new rows and new collections, in place', () => {
    const base = cloneCollections(DEMO.records);
    const before = base.customers.length;
    const out = applyOverlays(base, [
      { collection: 'customers', record: { id: 'C-0001', tier: 'trade' } },
      { collection: 'customers', record: { id: 'C-9001', name: 'New Person' } },
      { collection: 'brand_new', record: { id: 'B-1' } },
    ]);
    expect(out).toBe(base);
    expect(base.customers).toHaveLength(before + 1);
    expect(base.customers[0]).toMatchObject({ id: 'C-0001', tier: 'trade' });
    expect(base.customers[0].name).toBeTruthy();
    expect(base.brand_new).toEqual([{ id: 'B-1' }]);
    expect(DEMO.records.customers).toHaveLength(before);
  });

  it('cloneCollections copies every row; toOverlays and countRecords read a set of collections', () => {
    const copy = cloneCollections(DEMO.records);
    expect(copy).toEqual(DEMO.records);
    expect(copy.customers).not.toBe(DEMO.records.customers);
    expect(copy.customers[0]).not.toBe(DEMO.records.customers[0]);
    expect(toOverlays(undefined)).toEqual([]);
    expect(toOverlays({ a: [{ id: '1' }, { id: '2' }], b: [{ id: '3' }] })).toEqual([{ collection: 'a', record: { id: '1' } }, { collection: 'a', record: { id: '2' } }, { collection: 'b', record: { id: '3' } }]);
    expect(countRecords(undefined)).toBe(0);
    expect(countRecords({ a: [{ id: '1' }, { id: '2' }], b: [] })).toBe(2);
    expect(countRecords(DEMO.records)).toBe(554);
  });

  it('idPrefix gives a short stable prefix for new record ids', () => {
    expect(idPrefix('warehouse_rows')).toBe('WAR');
    expect(idPrefix('patients')).toBe('PAT');
    expect(idPrefix('__')).toBe('REC');
  });

  it('a record created during a shift gets an id from its collection, and the world built from the catalog of the demo file agrees with it', () => {
    const shift = new Shift(plainSpec(), fullAccessBadge(DEMO_CATALOG, AGENT));
    const done = shift.call('payments.refund', { orderId: 'O-1001', amount: 10, reason: 'test' });
    expect(done.result).toBe('allow');
    expect(shift.world.collections.refunds[0].id).toBe('REF-9001');
  });
});
