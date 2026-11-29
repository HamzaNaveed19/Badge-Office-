import { z } from 'zod';
import { assembleBadge, baselineGrants, consistentCaps, minimumLane, numberGrants, type GrantDraft } from '../badge/baseline';
import type { JobSpec } from '../badge/job';
import { applyChanges, codeRevise, type Change } from '../badge/revise';
import { structuralRules } from '../badge/rules';
import { ConstraintsSchema, DEFAULT_GLOBAL_LIMITS, DEFAULT_TTL_HOURS, LANES, MAX_TTL_HOURS, cleanConstraints, type Badge, type Grant } from '../badge/schema';
import { describeOp, findOp, isDestructive, isExposed, type Catalog } from '../catalog/schema';
import { asData, dropNulls } from '../llm/json';
import { APPETITES } from '../risk/appetite';
import { describeBound } from '../risk/bound';
import { PROVISIONER_DRAFT_SYSTEM, PROVISIONER_REVISE_SYSTEM, PROVISIONER_VERSION } from './prompts/provisioner';
import type { ProvisionerInput, ProvisionerOutput } from './protocol';
import { runAgent, type AgentCtx } from './runner';

/**
 * Provisioner: drafts and revises the badge. The model proposes grants; code
 * drops anything that names an unknown operation, forces the minimum lane,
 * and checks rules R1 to R5. A draft that fails is sent back once (FR-308);
 * after that the code baseline is used and the step is marked Degraded.
 */

const GrantDraftSchema = z.object({
  op: z.string().min(3).max(80),
  taskIds: z.array(z.string().max(20)).max(12).default([]),
  lane: z.enum(LANES).default('fast'),
  reviewerRole: z.string().max(80).optional(),
  rationale: z.string().max(300).default(''),
  constraints: ConstraintsSchema.default({}),
});

const DraftSchema = z.object({
  grants: z.array(GrantDraftSchema).min(1).max(40),
  globalLimits: z.object({ maxCallsPerMinute: z.number().int().positive().max(600), maxCallsPerDay: z.number().int().positive().max(100_000) }).optional(),
  ttlHours: z.number().positive().optional(),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

const ChangeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('add'), grant: GrantDraftSchema, reason: z.string().max(300).default('') }),
  z.object({ action: z.literal('modify'), grantId: z.string(), set: ConstraintsSchema.optional(), unset: z.array(z.string()).optional(), lane: z.enum(LANES).optional(), reason: z.string().max(300).default('') }),
  z.object({ action: z.literal('remove'), grantId: z.string(), reason: z.string().max(300).default('') }),
]);

const RevisionSchema = z.object({
  changes: z.array(ChangeSchema).max(30),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

/** Models send nulls, numeric strings and stray keys in constraints. Tidy before validating. */
function tidyConstraints(raw: unknown): unknown {
  const cleaned = cleanConstraints(raw as Record<string, unknown>);
  for (const [k, v] of Object.entries(cleaned)) {
    if (typeof v === 'string' && /^(max)/.test(k) && v.trim() !== '' && Number.isFinite(Number(v))) cleaned[k] = Number(v);
  }
  return cleaned;
}

function tidyGrant(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  const g = raw as Record<string, unknown>;
  return { ...g, constraints: tidyConstraints(g.constraints) };
}

function prepareDraft(raw: unknown): unknown {
  const v = dropNulls(raw) as Record<string, unknown>;
  if (Array.isArray(v?.grants)) v.grants = v.grants.map(tidyGrant);
  return v;
}

function prepareRevision(raw: unknown): unknown {
  const v = dropNulls(raw) as Record<string, unknown>;
  if (Array.isArray(v?.changes)) {
    // Models sometimes leave a stray empty entry in the list.
    v.changes = v.changes.filter((c) => c && typeof c === 'object').map((c) => {
      if (!c || typeof c !== 'object') return c;
      const change = c as Record<string, unknown>;
      return { ...change, ...(change.set ? { set: tidyConstraints(change.set) } : {}), ...(change.grant ? { grant: tidyGrant(change.grant) } : {}) };
    });
  }
  return v;
}

function tempBadge(grants: Grant[], catalog: Catalog, input: ProvisionerInput, ttlHours: number, globalLimits = DEFAULT_GLOBAL_LIMITS): Badge {
  return assembleBadge({
    badgeId: input.previous?.badgeId ?? 'bdg_draft',
    version: (input.previous?.version ?? 0) + 1,
    status: 'draft',
    agent: { name: input.jobSpec.agentName, purpose: input.jobSpec.purpose, model: '', promptVersion: '' },
    catalog,
    grants,
    globalLimits,
    ttlHours,
    appetite: APPETITES[input.appetite],
  });
}

/** Turn drafts into grants: unknown operations are dropped, lanes are raised to the code minimum. */
function groundDrafts(drafts: readonly GrantDraft[], catalog: Catalog, jobSpec: JobSpec, notes: string[]): GrantDraft[] {
  const taskIds = new Set(jobSpec.tasks.map((t) => t.id));
  const out: GrantDraft[] = [];
  for (const d of drafts) {
    const op = findOp(catalog, d.op);
    if (!op) {
      notes.push(`Dropped a grant for ${d.op}: no such operation`);
      continue;
    }
    const lane = d.lane === 'review' ? 'review' : minimumLane(op);
    if (lane !== d.lane) notes.push(`${op.id} moved to the review lane: code does not allow it in the fast lane`);
    out.push(consistentCaps({ ...d, lane, taskIds: d.taskIds.filter((t) => taskIds.has(t)) }));
  }
  return out;
}

function failures(badge: Badge, catalog: Catalog, jobSpec: JobSpec): string | undefined {
  const failed = structuralRules(badge, catalog, jobSpec).filter((r) => !r.pass);
  if (badge.grants.length === 0) return '- The badge has no usable grant. Grant the operations the tasks need.';
  return failed.length ? failed.map((r) => `- ${r.id} ${r.title}: ${r.detail}`).join('\n') : undefined;
}

function opLines(jobSpec: JobSpec, catalog: Catalog, alsoNamed: readonly (string | undefined)[] = []): string {
  const ids = [...new Set([...jobSpec.tasks.flatMap((t) => t.candidateOps), ...alsoNamed.filter((x): x is string => !!x)])];
  return ids
    .map((id) => findOp(catalog, id))
    .filter((op): op is NonNullable<typeof op> => !!op)
    .map((op) => `${describeOp(op)}${isExposed(op) ? ' EXPOSED' : ''}${isDestructive(op) || op.class === 'admin' ? ' REVIEW-ONLY' : ''}`)
    .join('\n');
}

function jobLines(jobSpec: JobSpec, jobText?: string): string {
  return `${jobText ? `The job as described: ${jobText}\n` : ''}${jobSpec.agentName}: ${jobSpec.purpose}\n${jobSpec.tasks.map((t) => `${t.id} ${t.description} -> ${t.candidateOps.join(', ') || '(no operation)'}`).join('\n')}`;
}

function badgeLines(badge: Badge): string {
  return badge.grants.map((g) => `${g.id} ${g.op} lane=${g.lane} tasks=${g.taskIds.join('+')} ${JSON.stringify(g.constraints)}`).join('\n');
}

export async function runProvisioner(input: ProvisionerInput, catalog: Catalog, ctx: AgentCtx): Promise<{ output: ProvisionerOutput; degraded: boolean }> {
  const appetite = APPETITES[input.appetite];
  const appetiteLine = `${appetite.preset}: at most $${appetite.moneyPerDay} moved per day, ${appetite.restrictedRecordsPerDay} restricted records read per day, ${appetite.externalSendsPerDay} external sends per day, 0 destructive actions`;
  const shared = `${asData('job_spec', jobLines(input.jobSpec, input.jobText))}\n${asData('operations', opLines(input.jobSpec, catalog, [...(input.findings ?? []).map((f) => f.op), ...(input.previous?.grants ?? []).map((g) => g.op)]))}\n${asData('appetite', appetiteLine)}`;
  const notes: string[] = [];

  if (!input.previous) {
    let sentBack = false;
    const run = await runAgent(
      { id: 'provisioner', version: PROVISIONER_VERSION, system: PROVISIONER_DRAFT_SYSTEM, maxTokens: 2200, schema: DraftSchema, prepare: prepareDraft },
      shared,
      ctx,
      {
        inputSummary: `Draft the first badge for ${input.jobSpec.agentName}`,
        summarize: (o) => `${o.grants.length} grants drafted`,
        check: (o) => {
          const scratch: string[] = [];
          const problems = failures(tempBadge(numberGrants(groundDrafts(o.grants, catalog, input.jobSpec, scratch)), catalog, input, o.ttlHours ?? DEFAULT_TTL_HOURS), catalog, input.jobSpec);
          if (problems) sentBack = true;
          return problems ? `The draft breaks these rules. Fix them and send the whole badge again:\n${problems}` : undefined;
        },
        fallback: () => ({ grants: baselineGrants(input.jobSpec, catalog), globalLimits: DEFAULT_GLOBAL_LIMITS, ttlHours: DEFAULT_TTL_HOURS }),
      },
    );
    const grants = numberGrants(groundDrafts(run.output.grants, catalog, input.jobSpec, notes));
    return {
      output: { grants, globalLimits: run.output.globalLimits ?? DEFAULT_GLOBAL_LIMITS, ttlHours: Math.min(run.output.ttlHours ?? DEFAULT_TTL_HOURS, MAX_TTL_HOURS), reasons: {}, notes, sentBack },
      degraded: run.degraded,
    };
  }

  const previous = input.previous;
  const findings = input.findings ?? [];
  const findingLines = findings.map((f, i) => `${i + 1}. ${f.kind}${f.grantId ? ` [${f.grantId}]` : ''}: ${f.detail}`).join('\n') || '(none)';
  const user = `${shared}\n${asData('previous_badge', `${badgeLines(previous)}\nBound per day: ${describeBound(previous.residualRisk)}`)}\n${asData('findings', findingLines)}`;
  let sentBack = false;
  const unused = new Set(findings.filter((f) => f.kind === 'unused_grant').map((f) => f.grantId));
  const apply = (changes: readonly Change[]) => {
    const applied = applyChanges(previous.grants, changes, catalog);
    return { ...applied, grants: applied.grants.map(consistentCaps) };
  };

  const run = await runAgent(
    { id: 'provisioner', version: PROVISIONER_VERSION, system: PROVISIONER_REVISE_SYSTEM, maxTokens: 1800, schema: RevisionSchema, prepare: prepareRevision },
    user,
    ctx,
    {
      inputSummary: `Revise badge version ${previous.version} against ${findings.length} findings`,
      summarize: (o) => `${o.changes.length} changes proposed`,
      check: (o) => {
        const applied = apply(o.changes as Change[]);
        // A grant the Trainee used for real work may be tightened, never removed.
        const kept = (o.changes as Change[]).filter((c) => c.action === 'remove' && !unused.has(c.grantId) && previous.grants.some((g) => g.id === c.grantId));
        const problems = [...applied.problems.map((p) => `- ${p}`), ...kept.map((c) => `- remove ${c.action === 'remove' ? c.grantId : ''}: the Trainee used this grant for its work. Tighten it with "modify" instead of removing it.`), failures(tempBadge(applied.grants, catalog, input, previous.validity.ttlHours, previous.globalLimits), catalog, input.jobSpec)].filter(Boolean).join('\n');
        if (problems) sentBack = true;
        return problems ? `The revised badge has these problems. Send the full corrected change list again:\n${problems}` : undefined;
      },
      fallback: () => ({ changes: codeRevise(previous, findings, catalog) as z.infer<typeof ChangeSchema>[] }),
    },
  );

  const applied = apply(run.output.changes as Change[]);
  notes.push(...applied.problems);
  return {
    output: { grants: applied.grants, globalLimits: previous.globalLimits, ttlHours: previous.validity.ttlHours, reasons: applied.reasons, notes, sentBack },
    degraded: run.degraded,
  };
}
