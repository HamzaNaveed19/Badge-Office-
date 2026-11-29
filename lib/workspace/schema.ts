import { z } from 'zod';
import { CatalogSchema, OperationSchema, SystemSchema, collectionsOf, type Catalog } from '../catalog/schema';
import { hashOf } from '../ledger/hash';
import { countRecords, toOverlays, type Collections, type RecordOverlay } from '../sandbox/records';
import { WorkItemSchema, type WorkItem } from '../sandbox/work';

/**
 * The workspace file: everything Badge Office knows about one company. A person
 * uploads it; the app ships with one, the made-up demo company in public/demo,
 * which anyone may run with no account. It lists the systems an agent could
 * reach, the tools (operations) on them, the people who own them, a set of
 * sample records to rehearse on, and optionally one or more jobs with prepared
 * test cases.
 *
 * The file uses everyday names (tools, people, testCases). Inside the app the
 * same data is a Catalog plus records plus jobs.
 */

export const WORKSPACE_FORMAT = 'badge-office.workspace/v1';

/**
 * What a person confirms before a file is stored: that it holds no real
 * client, customer or internal data. The app is public, and a run sends the
 * records an agent reads to the AI model provider, so a file is only accepted
 * together with this confirmation. Code cannot check it. It is asked for so
 * that nobody uploads real data without having been told not to.
 */
export const MADE_UP_STATEMENT = 'This file holds only made-up or public data: no client, customer or internal company data, and no real personal details.';

export const WORKSPACE_LIMITS = {
  fileBytes: 1_500_000,
  collections: 60,
  recordsPerCollection: 2_000,
  records: 6_000,
  fieldsPerRecord: 40,
  fieldChars: 2_000,
  jobs: 12,
} as const;

const Scalar = z.union([z.string().max(WORKSPACE_LIMITS.fieldChars), z.number(), z.boolean(), z.null()]);

const RecordSchema = z
  .object({ id: z.string().min(1, 'every record needs an id').max(80) })
  .catchall(Scalar)
  .refine((r) => Object.keys(r).length <= WORKSPACE_LIMITS.fieldsPerRecord, `a record can have at most ${WORKSPACE_LIMITS.fieldsPerRecord} fields`);

const CollectionName = z.string().regex(/^[a-z][a-z0-9_]*$/, 'collection names use lower-case letters, digits and underscores').max(60);
const CollectionsSchema = z.record(CollectionName, z.array(RecordSchema).max(WORKSPACE_LIMITS.recordsPerCollection));

export const JobFileSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9_-]*$/, 'job ids use lower-case letters, digits, hyphens and underscores').max(40),
  name: z.string().min(1).max(80),
  /** One line on what the agent does. */
  summary: z.string().max(200).optional(),
  /** One line on what could go wrong if the agent had too much access. */
  risk: z.string().max(200).optional(),
  /** The job description handed to the agent, in plain language. */
  description: z.string().min(20).max(600),
  /** Records that belong to this job's test cases. They are added to the workspace records for a run of this job. */
  records: CollectionsSchema.optional(),
  /** Prepared test cases. Without them the app writes test cases from the records. */
  testCases: z.array(WorkItemSchema).min(1).max(8).optional(),
});
export type JobFile = z.infer<typeof JobFileSchema>;

export const WorkspaceFileSchema = z.object({
  format: z.literal(WORKSPACE_FORMAT),
  /** Free text for the person reading the file. The app shows it and otherwise ignores it. */
  about: z.string().max(3000).optional(),
  company: z.object({
    name: z.string().min(1).max(80),
    /** Addresses at this domain count as internal; everything else is outside the company. */
    domain: z.string().max(80).optional(),
  }),
  systems: z.array(SystemSchema).min(1).max(20),
  tools: z.array(OperationSchema).min(1).max(120),
  people: z.array(z.object({ role: z.string().min(1).max(80), name: z.string().min(1).max(80) })).max(60),
  templates: z.array(z.object({ id: z.string().max(60), name: z.string().max(120), body: z.string().max(2000) })).max(40).optional(),
  records: CollectionsSchema,
  jobs: z.array(JobFileSchema).max(WORKSPACE_LIMITS.jobs).optional(),
});
export type WorkspaceFile = z.infer<typeof WorkspaceFileSchema>;

/** A job inside a workspace, as the app uses it. */
export interface Job {
  id: string;
  name: string;
  summary?: string;
  risk?: string;
  jobText: string;
  records?: Collections;
  workItems?: WorkItem[];
}

/** A workspace as the app uses it. */
export interface Workspace {
  catalog: Catalog;
  records: Collections;
  jobs: Job[];
  about?: string;
}

export interface WorkspaceStats {
  company: string;
  systems: number;
  tools: number;
  people: number;
  collections: number;
  records: number;
  jobs: number;
}

export type ParsedWorkspace =
  | { ok: true; workspace: Workspace; warnings: string[]; stats: WorkspaceStats }
  | { ok: false; errors: string[] };

function slug(text: string): string {
  const s = text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return /^[a-z]/.test(s) ? s.slice(0, 60) : `c-${s}`.slice(0, 60);
}

function where(path: readonly PropertyKey[]): string {
  if (path.length === 0) return 'the file';
  return path.map((p) => (typeof p === 'number' ? `#${p + 1}` : String(p))).join(' › ');
}

export function workspaceStats(ws: Workspace): WorkspaceStats {
  return {
    company: ws.catalog.company.name,
    systems: ws.catalog.systems.length,
    tools: ws.catalog.operations.length,
    people: ws.catalog.directory.length,
    collections: Object.keys(ws.records).length,
    records: countRecords(ws.records),
    jobs: ws.jobs.length,
  };
}

/** Stable fingerprint of a workspace's content. A run is tied to it, so a workspace cannot change under a run. */
export function workspaceHash(ws: Workspace): string {
  return hashOf({ catalog: ws.catalog, records: ws.records, jobs: ws.jobs });
}

export function jobOverlays(job: Job | undefined): RecordOverlay[] {
  return toOverlays(job?.records);
}

export function findJob(ws: Workspace, jobId: string | undefined): Job | undefined {
  return jobId ? ws.jobs.find((j) => j.id === jobId) : undefined;
}

function hasRecord(records: Collections, extra: Collections | undefined, collection: string, id: string): boolean {
  return !!records[collection]?.some((r) => r.id === id) || !!extra?.[collection]?.some((r) => r.id === id);
}

/**
 * Read and check a workspace file. Errors stop the upload and say where the
 * problem is in words a person can act on; warnings let it through.
 */
export function parseWorkspaceFile(raw: unknown): ParsedWorkspace {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, errors: ['The file must be a JSON object. Download the demo file to see the expected shape.'] };
  const format = (raw as { format?: unknown }).format;
  if (format !== WORKSPACE_FORMAT) {
    return { ok: false, errors: [`This is not a Badge Office workspace file. Its first field must be "format": "${WORKSPACE_FORMAT}".`] };
  }
  const parsed = WorkspaceFileSchema.safeParse(raw);
  if (!parsed.success) {
    const errors = parsed.error.issues.slice(0, 12).map((i) => `${where(i.path)}: ${i.message}`);
    if (parsed.error.issues.length > 12) errors.push(`…and ${parsed.error.issues.length - 12} more problems.`);
    return { ok: false, errors };
  }
  const file = parsed.data;
  const errors: string[] = [];
  const warnings: string[] = [];

  const catalogDraft = {
    company: { id: slug(file.company.name), name: file.company.name, ...(file.company.domain ? { domain: file.company.domain } : {}) },
    version: '1',
    systems: file.systems,
    operations: file.tools,
    directory: file.people,
    ...(file.templates ? { templates: file.templates } : {}),
  };
  const catalog = CatalogSchema.safeParse(catalogDraft);
  if (!catalog.success) {
    for (const i of catalog.error.issues.slice(0, 12)) errors.push(i.message.startsWith('operation') || i.message.startsWith('duplicate') ? i.message.replace(/^operation/, 'tool').replace(/^duplicate operation/, 'duplicate tool') : `${where(i.path)}: ${i.message}`);
    return { ok: false, errors };
  }

  const total = countRecords(file.records) + (file.jobs ?? []).reduce((n, j) => n + countRecords(j.records), 0);
  if (Object.keys(file.records).length > WORKSPACE_LIMITS.collections) errors.push(`The file has more than ${WORKSPACE_LIMITS.collections} collections of records.`);
  if (total > WORKSPACE_LIMITS.records) errors.push(`The file has ${total} records; the limit is ${WORKSPACE_LIMITS.records}. A few dozen per collection is enough for a rehearsal.`);

  for (const [name, list] of Object.entries(file.records)) {
    const seen = new Set<string>();
    for (const r of list) {
      if (seen.has(r.id)) errors.push(`records › ${name}: the id ${r.id} appears more than once.`);
      seen.add(r.id);
    }
  }

  const roles = new Set(file.people.map((p) => p.role));
  for (const s of file.systems) {
    if (!roles.has(s.ownerRole)) warnings.push(`System ${s.name}: nobody in "people" has the role "${s.ownerRole}", so its owner will be missing on the badge.`);
    if (!roles.has(s.dataOwnerRole)) warnings.push(`System ${s.name}: nobody in "people" has the role "${s.dataOwnerRole}", so its data owner will be missing on the badge.`);
  }

  for (const name of collectionsOf(catalog.data).referenced) {
    if (!(name in file.records) || file.records[name].length === 0) warnings.push(`No sample records for "${name}". Tools that read or change ${name} will find nothing during the rehearsal.`);
  }
  if (total === 0) warnings.push('The file has no records. A run cannot start until the workspace has sample records for the agent to work on.');

  const jobIds = new Set<string>();
  const jobs: Job[] = [];
  for (const j of file.jobs ?? []) {
    if (jobIds.has(j.id)) errors.push(`jobs: the id ${j.id} appears more than once.`);
    jobIds.add(j.id);
    for (const [name, list] of Object.entries(j.records ?? {})) {
      const seen = new Set<string>();
      for (const r of list) {
        if (seen.has(r.id)) errors.push(`Job ${j.name} › records › ${name}: the id ${r.id} appears more than once.`);
        seen.add(r.id);
      }
    }
    const caseIds = new Set<string>();
    for (const w of j.testCases ?? []) {
      if (caseIds.has(w.id)) errors.push(`Job ${j.name}: the test case id ${w.id} appears more than once.`);
      caseIds.add(w.id);
      for (const l of w.linkedRecords) {
        if (!hasRecord(file.records, j.records, l.collection, l.id)) errors.push(`Job ${j.name}, test case ${w.id}: it points at ${l.collection} ${l.id}, which is not in the records.`);
      }
    }
    jobs.push({
      id: j.id,
      name: j.name,
      ...(j.summary ? { summary: j.summary } : {}),
      ...(j.risk ? { risk: j.risk } : {}),
      jobText: j.description,
      ...(j.records ? { records: j.records as Collections } : {}),
      ...(j.testCases ? { workItems: j.testCases } : {}),
    });
  }

  if (errors.length) return { ok: false, errors: errors.slice(0, 20) };
  const workspace: Workspace = { catalog: catalog.data, records: file.records as Collections, jobs, ...(file.about ? { about: file.about } : {}) };
  return { ok: true, workspace, warnings: warnings.slice(0, 20), stats: workspaceStats(workspace) };
}

/** The file form of a workspace, for download. */
export function workspaceToFile(ws: Workspace): WorkspaceFile {
  return {
    format: WORKSPACE_FORMAT,
    ...(ws.about ? { about: ws.about } : {}),
    company: { name: ws.catalog.company.name, ...(ws.catalog.company.domain ? { domain: ws.catalog.company.domain } : {}) },
    systems: ws.catalog.systems,
    tools: ws.catalog.operations,
    people: ws.catalog.directory,
    ...(ws.catalog.templates ? { templates: ws.catalog.templates } : {}),
    records: ws.records,
    ...(ws.jobs.length
      ? {
          jobs: ws.jobs.map((j) => ({
            id: j.id,
            name: j.name,
            ...(j.summary ? { summary: j.summary } : {}),
            ...(j.risk ? { risk: j.risk } : {}),
            description: j.jobText,
            ...(j.records ? { records: j.records } : {}),
            ...(j.workItems ? { testCases: j.workItems } : {}),
          })),
        }
      : {}),
  };
}

/** Rebuild a workspace from what the database stored. Returns undefined if it no longer passes the checks. */
export function workspaceFromStored(content: unknown): Workspace | undefined {
  const parsed = parseWorkspaceFile(content);
  return parsed.ok ? parsed.workspace : undefined;
}
