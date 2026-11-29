import { z } from 'zod';
import { JobSpecSchema, type JobSpec } from '../badge/job';
import { describeOp, findOp, opsOfSystems, type Catalog } from '../catalog/schema';
import { asData, dropNulls } from '../llm/json';
import { RECRUITER_MAP_SYSTEM, RECRUITER_SCOUT_SYSTEM, RECRUITER_VERSION } from './prompts/recruiter';
import type { RecruiterInput, RecruiterOutput } from './protocol';
import { agentActor, runAgent, type AgentCtx } from './runner';

/**
 * Recruiter: turns the job text into tasks and maps them to systems. Two model
 * calls: the first chooses which systems to describe (its own tool calls),
 * the second maps tasks to the operations those systems offer.
 */

/** The Recruiter's tool allow-list. Any other tool name fails validation (FR-304). */
const RECRUITER_TOOLS = ['list_systems', 'describe_system'] as const;

const ScoutSchema = z.object({
  agentName: z.string().min(1).max(60),
  purpose: z.string().min(1).max(300),
  tool_calls: z.array(z.object({ tool: z.enum(RECRUITER_TOOLS), system: z.string().optional() })).max(8),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

const MapSchema = JobSpecSchema.extend({ confidence: z.enum(['low', 'medium', 'high']).optional() });

const STOP = new Set(['the', 'and', 'for', 'with', 'from', 'that', 'this', 'into', 'then', 'them', 'they', 'each', 'when', 'your', 'have', 'will', 'must', 'should', 'agent', 'anything', 'every', 'their', 'what', 'who', 'own']);
const words = (text: string) => text.toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 3 && !STOP.has(w)).map((w) => w.replace(/(ing|ed)$/, '').replace(/s$/, '').replace(/e$/, ''));

/** Code fallback: keyword match of the job text against operation descriptions. */
export function keywordJobSpec(jobText: string, catalog: Catalog, name = 'Custom Agent'): JobSpec {
  const wanted = new Set(words(jobText));
  const scored = catalog.operations
    .map((op) => ({ op, score: words(`${op.id.replace(/[._]/g, ' ')} ${op.description} ${op.resource}`).filter((w) => wanted.has(w)).length }))
    .filter((x) => x.score >= 2 && x.op.class !== 'admin' && x.op.class !== 'delete' && x.op.class !== 'export')
    .sort((a, b) => b.score - a.score)
    .slice(0, 8);
  const bySystem = new Map<string, string[]>();
  for (const { op } of scored) bySystem.set(op.system, [...(bySystem.get(op.system) ?? []), op.id]);
  const tasks = [...bySystem].map(([system, ops], i) => ({ id: `T${i + 1}`, description: `Work in ${catalog.systems.find((s) => s.id === system)?.name ?? system}`, systems: [system], candidateOps: ops }));
  return {
    agentName: name,
    purpose: jobText.replace(/\s+/g, ' ').slice(0, 280),
    tasks: tasks.length ? tasks : [{ id: 'T1', description: 'Do the job as described', systems: [], candidateOps: [] }],
    unmapped: tasks.length ? [] : [{ need: jobText.replace(/\s+/g, ' ').slice(0, 180), reason: 'No operation in this company matches the description' }],
    assumptions: ['Mapped by keyword because the model output could not be used'],
  };
}

/**
 * Systems whose operations match the job text strongly: the summed word overlap of a system's
 * operations is high. A safety net for a scout that overlooks a system, not a replacement for it.
 */
export function strongSystems(jobText: string, catalog: Catalog, threshold = 7): string[] {
  const wanted = new Set(words(jobText));
  const total = new Map<string, number>();
  for (const op of catalog.operations) {
    const hits = new Set(words(`${op.id.replace(/[._]/g, ' ')} ${op.description} ${op.resource}`).filter((w) => wanted.has(w))).size;
    total.set(op.system, (total.get(op.system) ?? 0) + hits);
  }
  return [...total].filter(([, n]) => n >= threshold).sort((a, b) => b[1] - a[1]).map(([system]) => system);
}

function keywordSystems(jobText: string, catalog: Catalog): string[] {
  return [...new Set(keywordJobSpec(jobText, catalog).tasks.flatMap((t) => t.systems))].slice(0, 5);
}

const APPROVAL = /\b(approv\w*|escalat\w*|sign[- ]?off|supervisor|manager review|human review|review by)\b/i;

/** Keep only operations and systems that exist; whatever the model invented is reported, not used. */
function ground(spec: JobSpec, catalog: Catalog, allowedSystems: readonly string[]): JobSpec {
  const allowed = new Set(allowedSystems);
  const invented: string[] = [];
  const tasks = spec.tasks.map((t, i) => {
    const ops = [...new Set(t.candidateOps)].filter((id) => {
      const op = findOp(catalog, id);
      if (op && allowed.has(op.system)) return true;
      invented.push(id);
      return false;
    });
    return { id: `T${i + 1}`, description: t.description, systems: [...new Set(ops.map((id) => id.split('.')[0]))], candidateOps: ops };
  });
  // Asking a person is not an operation to map: the review lane handles it.
  const approvals = spec.unmapped.filter((u) => APPROVAL.test(u.need));
  return {
    ...spec,
    tasks,
    assumptions: approvals.length ? [...spec.assumptions, 'Approval by a person is handled by the review lane, not by an operation'].slice(0, 8) : spec.assumptions,
    unmapped: [...spec.unmapped.filter((u) => !APPROVAL.test(u.need)), ...invented.map((id) => ({ need: id, reason: 'The Recruiter named an operation that does not exist; it was dropped' }))].slice(0, 10),
  };
}

export async function runRecruiter(input: RecruiterInput & { jobText: string }, catalog: Catalog, ctx: AgentCtx): Promise<{ output: RecruiterOutput; degraded: boolean }> {
  const systemsList = catalog.systems.map((s) => `${s.id}: ${s.name} - ${s.holds ?? 'no description'}. Operations: ${opsOfSystems(catalog, [s.id]).map((o) => o.id.split('.')[1]).join(', ')}`).join('\n');
  const job = asData('job_text', input.jobText);

  ctx.entries.push({ ts: new Date(ctx.now()).toISOString(), kind: 'tool_call', actor: agentActor('recruiter'), toolCall: { op: 'list_systems', params: {} }, output: { summary: `${catalog.systems.length} systems listed`, full: systemsList }, station: 1 });

  const scout = await runAgent(
    { id: 'recruiter', version: RECRUITER_VERSION, system: RECRUITER_SCOUT_SYSTEM, maxTokens: 1000, schema: ScoutSchema, prepare: dropNulls },
    `${asData('systems', systemsList)}\n${job}`,
    ctx,
    {
      inputSummary: 'Job text and the list of systems',
      summarize: (o) => `${o.agentName}: wants to describe ${o.tool_calls.filter((t) => t.tool === 'describe_system').map((t) => t.system).join(', ') || 'no system'}`,
      fallback: () => ({ agentName: 'Custom Agent', purpose: input.jobText.slice(0, 280), tool_calls: keywordSystems(input.jobText, catalog).map((system) => ({ tool: 'describe_system' as const, system })) }),
    },
  );

  const known = new Set(catalog.systems.map((s) => s.id));
  const chosen = [...new Set(scout.output.tool_calls.filter((t) => t.tool === 'describe_system' && t.system && known.has(t.system)).map((t) => t.system as string))].slice(0, 5);
  // A second opinion from code: systems whose operations clearly match the job text are described too (at most two more).
  const alsoMatched = strongSystems(input.jobText, catalog).filter((s) => !chosen.includes(s)).slice(0, Math.min(2, 5 - chosen.length));
  const described = [...chosen, ...alsoMatched];
  for (const system of described) {
    const ops = opsOfSystems(catalog, [system]);
    ctx.entries.push({ ts: new Date(ctx.now()).toISOString(), kind: 'tool_call', actor: agentActor('recruiter'), toolCall: { op: 'describe_system', params: { system } }, output: { summary: `${ops.length} operations in ${system}`, full: ops.map(describeOp).join('\n') }, station: 1 });
  }

  const opLines = opsOfSystems(catalog, described).map(describeOp).join('\n');
  const mapped = await runAgent(
    { id: 'recruiter', version: RECRUITER_VERSION, system: RECRUITER_MAP_SYSTEM, maxTokens: 2000, schema: MapSchema, prepare: dropNulls },
    `${asData('operations', opLines || '(no system matched the job)')}\n${job}\nSuggested name: ${scout.output.agentName}`,
    ctx,
    {
      inputSummary: `Job text and the operations of ${described.join(', ') || 'no system'}`,
      summarize: (o) => `${o.tasks.length} tasks mapped to ${new Set(o.tasks.flatMap((t) => t.candidateOps)).size} operations; ${o.unmapped.length} unmapped`,
      retrievedContext: described.map((system) => ({ source: 'describe_system', ref: system, excerpt: opsOfSystems(catalog, [system]).map((o) => o.id).join(', ') })),
      fallback: () => keywordJobSpec(input.jobText, catalog, scout.output.agentName),
    },
  );

  const { confidence: _c, ...spec } = mapped.output as JobSpec & { confidence?: string };
  void _c;
  return { output: { jobSpec: ground(spec, catalog, described.length ? described : [...known]), described }, degraded: scout.degraded || mapped.degraded };
}
