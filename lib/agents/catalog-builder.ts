import { z } from 'zod';
import { buildCatalog, guessOperation, type ImportedTool } from '../catalog/import';
import { OP_CLASSES, PARAM_KINDS, SENSITIVITIES, type Operation, type SystemSpec } from '../catalog/schema';
import { asData, dropNulls } from '../llm/json';
import { CATALOG_BUILDER_SYSTEM, CATALOG_BUILDER_VERSION } from './prompts/catalog-builder';
import type { CatalogBuilderOutput, FieldConfidence } from './protocol';
import { runAgent, type AgentCtx } from './runner';

/**
 * Catalog Builder (setup agent): classifies operations from a paragraph about
 * a stack or from a tool list, and marks its confidence per field. Unknown
 * values default to the most restrictive, and a person must confirm every
 * classification before a run uses the catalog (FR-903, FR-904).
 */

const Conf = z.enum(['low', 'medium', 'high']);

const DraftSchema = z.object({
  companyName: z.string().max(80).default('Imported Company'),
  systems: z.array(z.object({ id: z.string().max(40), name: z.string().max(60).optional(), holds: z.string().max(120).optional(), ownerRole: z.string().max(80).optional(), dataOwnerRole: z.string().max(80).optional() })).max(8).default([]),
  operations: z
    .array(
      z.object({
        id: z.string().min(3).max(80),
        description: z.string().max(240).default(''),
        class: z.enum(OP_CLASSES).catch('admin'),
        resource: z.string().max(60).default('records'),
        sensitivity: z.enum(SENSITIVITIES).catch('restricted'),
        reversible: z.boolean().catch(false),
        external: z.boolean().catch(true),
        bulk: z.boolean().catch(true),
        moneyParam: z.string().optional(),
        params: z.array(z.object({ name: z.string().min(1).max(60), type: z.enum(['string', 'number', 'boolean']).catch('string'), kind: z.enum(PARAM_KINDS).optional().catch(undefined), ref: z.string().max(60).optional(), required: z.boolean().optional() })).max(12).default([]),
        confidence: z.object({ class: Conf.catch('low'), sensitivity: Conf.catch('low'), reversible: Conf.catch('low'), external: Conf.catch('low') }).partial().default({}),
      }),
    )
    .min(1)
    .max(30),
});
type Draft = z.infer<typeof DraftSchema>;

/** Stack words a paragraph may mention, for the code fallback. */
const STACK: [RegExp, string, string][] = [
  [/\b(crm|customers?|salesforce|hubspot)\b/i, 'crm', 'customers'],
  [/\b(billing|payments?|invoic\w*|finance|accounting|erp|stripe)\b/i, 'billing', 'invoices'],
  [/\b(e-?mail|mailbox|outlook|gmail|messag\w*|slack)\b/i, 'messaging', 'messages'],
  [/\b(helpdesk|support|tickets?|zendesk|service desk)\b/i, 'helpdesk', 'tickets'],
  [/\b(hr|payroll|employees?|recruit\w*|workday)\b/i, 'hr', 'employees'],
  [/\b(files?|drive|documents?|sharepoint|wiki)\b/i, 'documents', 'documents'],
  [/\b(database|warehouse|analytics|snowflake|bigquery|sql)\b/i, 'data', 'tables'],
  [/\b(code|git\w*|repos?|deploy\w*|ci|pipeline|kubernetes)\b/i, 'devops', 'deployments'],
];

function fallbackFromText(text: string): Draft {
  const hits = STACK.filter(([re]) => re.test(text));
  const systems = (hits.length ? hits : [STACK[0]]).slice(0, 5);
  const low = { class: 'low', sensitivity: 'low', reversible: 'low', external: 'low' } as const;
  return {
    companyName: 'Described Company',
    systems: systems.map(([, id]) => ({ id })),
    operations: systems.flatMap(([, id, resource]) => {
      const one = resource.replace(/s$/, '');
      const idParam = { name: `${one}Id`, type: 'string' as const, kind: 'id' as const, ref: resource, required: true };
      return [
        { id: `${id}.get_${one}`, description: `Read one ${one}`, class: 'read' as const, resource, sensitivity: 'restricted' as const, reversible: true, external: false, bulk: false, params: [idParam], confidence: low },
        { id: `${id}.search_${resource}`, description: `Search ${resource}`, class: 'search' as const, resource, sensitivity: 'restricted' as const, reversible: true, external: false, bulk: true, params: [{ name: 'query', type: 'string' as const, kind: 'query' as const }, { name: 'limit', type: 'number' as const, kind: 'limit' as const }], confidence: low },
        { id: `${id}.update_${one}`, description: `Change one ${one}`, class: 'update' as const, resource, sensitivity: 'restricted' as const, reversible: false, external: true, bulk: false, params: [idParam, { name: 'status', type: 'string' as const, kind: 'field' as const }], confidence: low },
      ];
    }),
  };
}

function fallbackFromTools(tools: readonly ImportedTool[], companyName: string): Draft {
  const guessed = tools.map(guessOperation);
  return {
    companyName,
    systems: [...new Set(guessed.map((g) => g.op.system))].map((id) => ({ id })),
    operations: guessed.map(({ op, confidence }) => ({ ...op, params: op.params, confidence })) as Draft['operations'],
  };
}

export async function runCatalogBuilder(input: { text?: string; tools?: ImportedTool[]; companyName?: string }, ctx: AgentCtx): Promise<{ output: CatalogBuilderOutput; degraded: boolean }> {
  const name = input.companyName?.trim() || 'Imported Company';
  const source = input.tools
    ? asData('tools', input.tools.map((t) => `${t.name}(${t.params.map((p) => `${p.name}:${p.type}${p.required ? '' : '?'}`).join(', ')}) - ${t.description}`).join('\n'))
    : asData('stack', input.text ?? '');
  const task = input.tools ? 'Classify every tool in <tools> as one operation. Keep each tool as exactly one operation; choose a system for it.' : 'Write the catalog for the stack described in <stack>.';

  const run = await runAgent(
    { id: 'catalog_builder', version: CATALOG_BUILDER_VERSION, system: CATALOG_BUILDER_SYSTEM, maxTokens: 3200, schema: DraftSchema, prepare: dropNulls },
    `${task}\nCompany name: ${name}\n${source}`,
    ctx,
    {
      inputSummary: input.tools ? `${input.tools.length} tools to classify` : 'A paragraph describing a software stack',
      summarize: (o) => `${o.operations.length} operations in ${new Set(o.operations.map((x) => x.id.split('.')[0])).size} systems`,
      fallback: () => (input.tools ? fallbackFromTools(input.tools, name) : fallbackFromText(input.text ?? '')),
    },
  );

  const draft = run.output;
  const operations: Operation[] = draft.operations.map((o) => ({
    id: o.id, system: o.id.split('.')[0], description: o.description || o.id, class: o.class, resource: o.resource, sensitivity: o.sensitivity,
    reversible: o.reversible, external: o.external, bulk: o.bulk, ...(o.moneyParam ? { moneyParam: o.moneyParam } : {}),
    params: o.params.map((p) => ({ name: p.name, type: p.type, ...(p.kind ? { kind: p.kind } : {}), ...(p.ref ? { ref: p.ref } : {}), ...(p.required ? { required: true } : {}) })),
  }));
  const catalog = buildCatalog(input.companyName?.trim() || draft.companyName, draft.systems as Partial<SystemSpec>[], operations);

  const confidence: CatalogBuilderOutput['confidence'] = {};
  catalog.operations.forEach((op, i) => {
    const c = draft.operations[i]?.confidence ?? {};
    const level = (v: FieldConfidence | undefined): FieldConfidence => (run.degraded ? 'low' : v ?? 'low');
    confidence[op.id] = { class: level(c.class), sensitivity: level(c.sensitivity), reversible: level(c.reversible), external: level(c.external), bulk: run.degraded ? 'low' : 'medium' };
  });
  const lowCount = Object.values(confidence).filter((c) => Object.values(c).includes('low')).length;
  return { output: { catalog, confidence, notes: [`${lowCount} of ${catalog.operations.length} operations have a low-confidence field. Review each one before a run uses this company.`] }, degraded: run.degraded };
}
