import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { hasRecords, storedWorkspace } from '@/lib/agents/session';
import { WORKSPACE_FORMAT, WORKSPACE_LIMITS, WorkspaceFileSchema, parseWorkspaceFile, workspaceFromStored, workspaceHash, workspaceStats, workspaceToFile, type WorkspaceFile } from '@/lib/workspace/schema';
import { tinyFile, tinyWorkspace } from '../fixtures/tiny-workspace';
import { DEMO, DEMO_PATH, demoCopy } from '../helpers';

const wire = <T,>(value: T): unknown => JSON.parse(JSON.stringify(value));
const errorsOf = (file: unknown): string[] => {
  const parsed = parseWorkspaceFile(wire(file));
  return parsed.ok ? [] : parsed.errors;
};
const warningsOf = (file: unknown): string[] => {
  const parsed = parseWorkspaceFile(wire(file));
  if (!parsed.ok) throw new Error(parsed.errors.join('\n'));
  return parsed.warnings;
};
const edited = (change: (file: WorkspaceFile) => void): WorkspaceFile => {
  const file = tinyFile();
  change(file);
  return file;
};

describe('the demo workspace file', () => {
  const raw = JSON.parse(readFileSync(DEMO_PATH, 'utf8')) as WorkspaceFile;

  it('parses with no warnings and the expected contents', () => {
    const parsed = parseWorkspaceFile(raw);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings).toEqual([]);
    expect(parsed.stats).toEqual({ company: 'Quillfeather Supply Co.', systems: 10, tools: 45, people: 11, collections: 19, records: 554, jobs: 4 });
    expect(workspaceStats(parsed.workspace)).toEqual(parsed.stats);
    expect(parsed.workspace.about).toMatch(/^DEMO FILE/);
  });

  it('says in its own words that the data is made up', () => {
    expect(raw.format).toBe(WORKSPACE_FORMAT);
    expect(raw.about).toMatch(/made-up/);
    expect(raw.about).toMatch(/invented/);
  });

  it('is well inside every limit of the format', () => {
    expect(readFileSync(DEMO_PATH).byteLength).toBeLessThan(WORKSPACE_LIMITS.fileBytes);
    expect(Object.keys(raw.records).length).toBeLessThanOrEqual(WORKSPACE_LIMITS.collections);
    for (const list of Object.values(raw.records)) expect(list.length).toBeLessThanOrEqual(WORKSPACE_LIMITS.recordsPerCollection);
    expect(raw.jobs!.length).toBeLessThanOrEqual(WORKSPACE_LIMITS.jobs);
  });

  it('becomes a catalog with no seed and no fictional flag, and jobs with a job text and test cases', () => {
    expect(DEMO.catalog.company).toEqual({ id: 'quillfeather-supply-co', name: 'Quillfeather Supply Co.', domain: 'quillfeather.example' });
    expect(DEMO.catalog.operations.map((o) => o.id)).toEqual(raw.tools.map((t) => t.id));
    expect(DEMO.catalog.directory).toEqual(raw.people);
    expect(DEMO.jobs.map((j) => [j.id, j.workItems?.length])).toEqual([['refund-agent', 6], ['invoice-agent', 6], ['release-agent', 5], ['migration-agent', 5]]);
    expect(DEMO.jobs[0].jobText).toBe(raw.jobs![0].description);
    expect(DEMO.jobs[0].workItems).toEqual(raw.jobs![0].testCases);
  });
});

describe('parseWorkspaceFile refuses what is not a workspace file', () => {
  it('refuses anything that is not a JSON object', () => {
    for (const bad of [null, undefined, 'a string', 42, true, [], [tinyFile()]]) {
      expect(parseWorkspaceFile(bad)).toEqual({ ok: false, errors: ['The file must be a JSON object. Download the demo file to see the expected shape.'] });
    }
  });

  it('refuses a missing or wrong format, naming the expected one', () => {
    const { format: _format, ...noFormat } = tinyFile();
    void _format;
    for (const bad of [noFormat, { ...tinyFile(), format: 'badge-office.workspace/v2' }, { ...tinyFile(), format: 1 }, {}]) {
      const parsed = parseWorkspaceFile(wire(bad));
      expect(parsed).toEqual({ ok: false, errors: [`This is not a Badge Office workspace file. Its first field must be "format": "${WORKSPACE_FORMAT}".`] });
    }
  });

  it('says where a field is wrong, in words', () => {
    const errors = errorsOf(edited((f) => {
      (f.records.patients[1] as Record<string, unknown>).id = '';
      (f.company as Record<string, unknown>).name = '';
    }));
    expect(errors.some((e) => e.startsWith('records › patients › #2 › id:'))).toBe(true);
    expect(errors.some((e) => e.startsWith('company › name:'))).toBe(true);
  });

  it('refuses a missing section', () => {
    for (const key of ['company', 'systems', 'tools', 'people', 'records'] as const) {
      const file = tinyFile() as Partial<WorkspaceFile>;
      delete file[key];
      expect(errorsOf(file).some((e) => e.startsWith(`${key}:`)), key).toBe(true);
    }
  });

  it('refuses a record value that is not a plain value, and a collection name that is not lower case', () => {
    expect(errorsOf(edited((f) => { (f.records.patients[0] as Record<string, unknown>).tags = ['a']; })).length).toBeGreaterThan(0);
    expect(errorsOf(edited((f) => { (f.records as Record<string, unknown>)['Bad Name'] = [{ id: 'X-1' }]; })).length).toBeGreaterThan(0);
  });

  it('caps the number of problems it reports', () => {
    const errors = errorsOf(edited((f) => {
      f.records.patients = Array.from({ length: 30 }, () => ({ id: '' }));
    }));
    expect(errors).toHaveLength(13);
    expect(errors[12]).toBe('…and 18 more problems.');
  });
});

describe('parseWorkspaceFile checks the file against itself', () => {
  it('refuses a record id listed twice in one collection', () => {
    expect(errorsOf(edited((f) => { f.records.patients.push({ id: 'P-1', name: 'Again' }); }))).toEqual(['records › patients: the id P-1 appears more than once.']);
    // The same id in two different collections is fine.
    expect(errorsOf(edited((f) => { f.records.rooms.push({ id: 'P-1', name: 'Room P' }); }))).toEqual([]);
  });

  it('refuses a job id listed twice, and a test case id listed twice inside a job', () => {
    expect(errorsOf(edited((f) => { f.jobs!.push({ ...f.jobs![1] }); }))).toEqual(['jobs: the id no-cases appears more than once.']);
    expect(errorsOf(edited((f) => { f.jobs![0].testCases!.push({ ...f.jobs![0].testCases![0] }); }))).toEqual(['Job Reminder Agent: the test case id W1 appears more than once.']);
  });

  it('refuses a test case that points at a record the file does not have', () => {
    expect(errorsOf(edited((f) => { f.jobs![0].testCases![0].linkedRecords = [{ collection: 'patients', id: 'P-404' }]; }))).toEqual(['Job Reminder Agent, test case W1: it points at patients P-404, which is not in the records.']);
    expect(errorsOf(edited((f) => { f.jobs![0].testCases![0].linkedRecords = [{ collection: 'visits', id: 'V-1' }]; }))).toHaveLength(1);
  });

  it("accepts a test case that points at one of the job's own rows", () => {
    const file = edited((f) => {
      f.jobs![0].records = { patients: [{ id: 'P-9', name: 'Job Patient', email: 'job@inbox.example' }] };
      f.jobs![0].testCases![0].linkedRecords = [{ collection: 'patients', id: 'P-9' }];
    });
    expect(errorsOf(file)).toEqual([]);
    const parsed = parseWorkspaceFile(wire(file));
    expect(parsed.ok && parsed.workspace.jobs[0].records).toEqual({ patients: [{ id: 'P-9', name: 'Job Patient', email: 'job@inbox.example' }] });
  });

  it('refuses more records than the limit', () => {
    const many = (prefix: string) => Array.from({ length: 1600 }, (_, i) => ({ id: `${prefix}-${i}` }));
    const errors = errorsOf(edited((f) => {
      f.records = { patients: many('P'), rooms: many('R'), visits: many('V'), notes: many('N') };
      f.jobs = [];
    }));
    expect(errors).toEqual([`The file has 6400 records; the limit is ${WORKSPACE_LIMITS.records}. A few dozen per collection is enough for a rehearsal.`]);
    // One collection over its own limit is refused by the schema.
    expect(errorsOf(edited((f) => { f.records.rooms = Array.from({ length: WORKSPACE_LIMITS.recordsPerCollection + 1 }, (_, i) => ({ id: `R-${i}` })); f.jobs = []; })).length).toBeGreaterThan(0);
  });

  it('counts the rows of jobs towards the limit', () => {
    const many = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => ({ id: `${prefix}-${i}` }));
    const errors = errorsOf(edited((f) => {
      f.records = { patients: many('P', 2000), rooms: many('R', 2000), visits: many('V', 1500) };
      f.jobs = [{ id: 'big', name: 'Big', description: 'A job that brings a great many rows of its own.', records: { notes: many('N', 600) } }];
    }));
    expect(errors).toEqual([`The file has 6100 records; the limit is ${WORKSPACE_LIMITS.records}. A few dozen per collection is enough for a rehearsal.`]);
  });

  it('refuses a tool that names an unknown system, a tool id listed twice, and a tool id that does not start with its system', () => {
    expect(errorsOf(edited((f) => { f.tools[0] = { ...f.tools[0], id: 'fax.send_fax', system: 'fax' }; }))).toEqual(['tool fax.send_fax names unknown system fax']);
    expect(errorsOf(edited((f) => { f.tools.push({ ...f.tools[0] }); }))).toEqual(['duplicate tool desk.get_patient']);
    expect(errorsOf(edited((f) => { f.tools[0] = { ...f.tools[0], id: 'mail.get_patient' }; }))).toContain('tool mail.get_patient must start with its system id');
  });

  it('refuses a job description that is too short or too long', () => {
    expect(errorsOf(edited((f) => { f.jobs![1].description = 'Too short.'; })).length).toBeGreaterThan(0);
    expect(errorsOf(edited((f) => { f.jobs![1].description = 'x'.repeat(601); })).length).toBeGreaterThan(0);
  });
});

describe('parseWorkspaceFile warns about what will make a run weaker', () => {
  it('the tiny file parses with no warnings', () => {
    expect(warningsOf(tinyFile())).toEqual([]);
  });

  it('warns when nobody holds the role that owns a system', () => {
    const warnings = warningsOf(edited((f) => {
      f.systems[0].ownerRole = 'Clinic Director';
      f.systems[0].dataOwnerRole = 'Privacy Officer';
    }));
    expect(warnings).toEqual([
      'System Front desk: nobody in "people" has the role "Clinic Director", so its owner will be missing on the badge.',
      'System Front desk: nobody in "people" has the role "Privacy Officer", so its data owner will be missing on the badge.',
    ]);
    expect(warningsOf(edited((f) => { f.people = []; }))).toHaveLength(2);
  });

  it('warns when a collection the tools read has no records, but not for one they only write to', () => {
    expect(warningsOf(edited((f) => { delete f.records.rooms; }))).toEqual(['No sample records for "rooms". Tools that read or change rooms will find nothing during the rehearsal.']);
    expect(warningsOf(edited((f) => { f.records.rooms = []; }))).toHaveLength(1);
    // "reminders" is only written to, so it needs no sample records.
    expect(warningsOf(tinyFile()).some((w) => w.includes('reminders'))).toBe(false);
  });

  it('accepts a file with no records at all, warns, and such a workspace cannot host a run', () => {
    const file = edited((f) => {
      f.records = {};
      f.jobs = [f.jobs![1]];
    });
    const parsed = parseWorkspaceFile(wire(file));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.warnings).toContain('The file has no records. A run cannot start until the workspace has sample records for the agent to work on.');
    expect(parsed.stats.records).toBe(0);
    expect(hasRecords(parsed.workspace)).toBe(false);
    expect(hasRecords(tinyWorkspace())).toBe(true);
  });

  it("a workspace whose only records are a job's rows can host a run", () => {
    const ws = tinyWorkspace((f) => {
      f.records = {};
      f.jobs = [{ id: 'own-rows', name: 'Own Rows', description: 'A job that brings every record it needs.', records: { patients: [{ id: 'P-9', name: 'Job Patient' }] } }];
    });
    expect(hasRecords(ws)).toBe(true);
  });
});

describe('workspace hash and the file form', () => {
  it('the file form parses back to the same workspace with the same hash', () => {
    for (const ws of [DEMO, tinyWorkspace()]) {
      const file = workspaceToFile(ws);
      expect(WorkspaceFileSchema.safeParse(wire(file)).success).toBe(true);
      const again = parseWorkspaceFile(wire(file));
      expect(again.ok).toBe(true);
      if (!again.ok) return;
      expect(again.workspace).toEqual(ws);
      expect(workspaceHash(again.workspace)).toBe(workspaceHash(ws));
      expect(workspaceFromStored(wire(file))).toEqual(ws);
    }
  });

  it('the file form of the demo workspace is the demo file itself', () => {
    expect(wire(workspaceToFile(DEMO))).toEqual(JSON.parse(readFileSync(DEMO_PATH, 'utf8')));
  });

  it('the hash is a SHA-256, stable across copies and key order', () => {
    const hash = workspaceHash(DEMO);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(workspaceHash(demoCopy())).toBe(hash);
    const shuffled = tinyWorkspace();
    shuffled.records = Object.fromEntries(Object.entries(shuffled.records).reverse());
    expect(workspaceHash(shuffled)).toBe(workspaceHash(tinyWorkspace()));
  });

  it('the hash changes when a record, a tool, a person or a job changes, and not when only the note for readers changes', () => {
    const base = workspaceHash(tinyWorkspace());
    expect(workspaceHash(tinyWorkspace((f) => { f.records.patients[0].name = 'Ada March'; }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.records.rooms.push({ id: 'R-3', name: 'Room 3' }); }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.tools[0].sensitivity = 'internal'; }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.people[0].name = 'Someone Else'; }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.jobs![0].description = `${f.jobs![0].description} Be polite.`; }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.jobs![0].testCases![0].expected = 'needs_review'; }))).not.toBe(base);
    expect(workspaceHash(tinyWorkspace((f) => { f.about = 'Another note.'; }))).toBe(base);
  });

  it('a stored workspace carries its hash and is confirmed unless said otherwise', () => {
    const ws = tinyWorkspace();
    expect(storedWorkspace('w1', 'Clinic', ws)).toEqual({ id: 'w1', name: 'Clinic', hash: workspaceHash(ws), workspace: ws, confirmed: true });
    expect(storedWorkspace('w1', 'Clinic', ws, false).confirmed).toBe(false);
  });

  it('what the database stored is rebuilt only if it still passes the checks', () => {
    expect(workspaceFromStored(wire(tinyFile()))).toEqual(tinyWorkspace());
    expect(workspaceFromStored({ format: WORKSPACE_FORMAT })).toBeUndefined();
    expect(workspaceFromStored(null)).toBeUndefined();
  });
});
