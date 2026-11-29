import { CatalogSchema, type Catalog, type Operation, type OpClass, type ParamSpec, type SystemSpec } from './schema';

/**
 * Tool-list import (F-27, FR-905). Reads OpenAI-style function lists and MCP
 * tool lists into one shape, and guesses risk metadata from tool names when no
 * model is available. Unknown values default to the most restrictive.
 */

export interface ImportedTool {
  name: string;
  description: string;
  params: { name: string; type: 'string' | 'number' | 'boolean'; required: boolean }[];
}

export const MAX_IMPORT_TOOLS = 40;

function paramsFromSchema(schema: unknown): ImportedTool['params'] {
  if (!schema || typeof schema !== 'object') return [];
  const s = schema as { properties?: Record<string, { type?: string }>; required?: string[] };
  const required = new Set(Array.isArray(s.required) ? s.required : []);
  return Object.entries(s.properties ?? {})
    .slice(0, 10)
    .map(([name, def]) => ({
      name: name.replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40) || 'value',
      type: def?.type === 'number' || def?.type === 'integer' ? ('number' as const) : def?.type === 'boolean' ? ('boolean' as const) : ('string' as const),
      required: required.has(name),
    }));
}

/** Accepts an array of tools, or an object with a `tools` or `functions` array, in OpenAI or MCP form. */
export function parseToolList(input: unknown): { ok: true; tools: ImportedTool[]; format: 'openai' | 'mcp' } | { ok: false; error: string } {
  const root = input as { tools?: unknown; functions?: unknown } | unknown[];
  const list = Array.isArray(root) ? root : Array.isArray(root?.tools) ? root.tools : Array.isArray((root as { functions?: unknown })?.functions) ? ((root as { functions: unknown[] }).functions) : undefined;
  if (!list) return { ok: false, error: 'Expected a list of tools, or an object with a "tools" list.' };
  if (list.length === 0) return { ok: false, error: 'The tool list is empty.' };
  if (list.length > MAX_IMPORT_TOOLS) return { ok: false, error: `The tool list has ${list.length} tools; the limit is ${MAX_IMPORT_TOOLS}.` };
  const tools: ImportedTool[] = [];
  let format: 'openai' | 'mcp' = 'openai';
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') return { ok: false, error: 'Every tool must be an object.' };
    const t = raw as { name?: unknown; description?: unknown; parameters?: unknown; inputSchema?: unknown; input_schema?: unknown; function?: { name?: unknown; description?: unknown; parameters?: unknown } };
    const fn = t.function && typeof t.function === 'object' ? t.function : t;
    if (t.inputSchema || t.input_schema) format = 'mcp';
    if (typeof fn.name !== 'string' || !fn.name.trim()) return { ok: false, error: 'Every tool needs a name.' };
    tools.push({
      name: fn.name.trim().slice(0, 80),
      description: typeof fn.description === 'string' ? fn.description.replace(/\s+/g, ' ').slice(0, 200) : '',
      params: paramsFromSchema((fn as { parameters?: unknown }).parameters ?? t.inputSchema ?? t.input_schema),
    });
  }
  return { ok: true, tools, format };
}

const VERBS: [RegExp, OpClass][] = [
  [/^(grant|revoke|assign_role|create_token|mint|configure|set_permission|admin)/, 'admin'],
  [/^(delete|remove|drop|purge|destroy|wipe|truncate)/, 'delete'],
  [/^(pay|refund|charge|transfer|payout|approve_payment|approve_invoice|reimburse|wire)/, 'pay'],
  [/^(send|email|notify|post|message|share|publish|reply|invite|sms|tweet)/, 'send'],
  [/^(export|download|dump|backup|extract)/, 'export'],
  [/^(run|execute|deploy|merge|trigger|start|restart|stop|migrate|apply|rollback)/, 'execute'],
  [/^(create|add|new|open|insert|register|book|schedule)/, 'create'],
  [/^(update|edit|set|change|modify|write|patch|close|assign|move|rename|approve)/, 'update'],
  [/^(list|search|find|query|lookup)/, 'search'],
  [/^(get|read|fetch|view|show|describe|check|count)/, 'read'],
];

/** Lowercase snake_case; may be empty. */
const bare = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
const slug = (s: string) => bare(s) || 'x';
const plural = (s: string) => (s.endsWith('s') ? s : `${s}s`);

/** Split a tool name into a system and a verb_noun, e.g. "crm.getCustomer" or "billing_refund_payment". */
export function splitToolName(name: string): { system: string; action: string } {
  const snake = name.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
  const dotted = snake.split(/[.:/]/);
  if (dotted.length > 1) return { system: slug(dotted[0]), action: slug(dotted.slice(1).join('_')) };
  const parts = slug(snake).split('_');
  const startsWithVerb = VERBS.some(([re]) => re.test(parts[0]));
  if (parts.length >= 3 && !startsWithVerb) return { system: parts[0], action: parts.slice(1).join('_') };
  return { system: 'tools', action: parts.join('_') };
}

/** The Catalog Builder's code fallback: class guessed from the verb in the tool name; everything unknown is restrictive. */
export function guessOperation(tool: ImportedTool): { op: Operation; confidence: Record<string, 'low' | 'medium' | 'high'> } {
  const { system, action } = splitToolName(tool.name);
  const match = VERBS.find(([re]) => re.test(action));
  const cls: OpClass = match?.[1] ?? 'admin';
  // What is left of the name after its verb names the collection; with nothing left it is just "records".
  let resource = plural(bare(action.replace(match?.[0] ?? /^/, '')) || 'record');
  // The record an id parameter points at: "invoiceId" and "invoice_id" point at invoices; a bare "id" points at the tool's own resource.
  const idTarget = (name: string) => bare(name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').replace(/_?id$/i, ''));
  // A tool that reads, changes or deletes one record acts on the record its id names, whatever else its name says
  // ("update_supplier_bank" with a supplierId changes a supplier).
  const firstTarget = tool.params.map((p) => (/(^|_)id$|Id$/.test(p.name) ? idTarget(p.name) : '')).find(Boolean);
  if ((cls === 'read' || cls === 'update' || cls === 'delete') && firstTarget && plural(firstTarget) !== resource) resource = plural(firstTarget);
  const params: ParamSpec[] = tool.params.map((p) => {
    const n = p.name.toLowerCase();
    const kind: ParamSpec['kind'] = /amount|total|price|sum/.test(n) && p.type === 'number' ? 'amount' : /(^|_)id$|Id$/.test(p.name) ? 'id' : /^(to|recipient|email|address)$/.test(n) ? (cls === 'send' ? 'recipient' : 'field') : /^(body|message|text|content)$/.test(n) ? 'body' : n === 'subject' ? 'subject' : /^(limit|max|count|page_size)$/.test(n) ? 'limit' : /^(query|q|search)$/.test(n) ? 'query' : /^env(ironment)?$/.test(n) ? 'environment' : cls === 'search' || cls === 'export' ? 'filter' : 'field';
    const ref = kind === 'id' ? (idTarget(p.name) ? plural(idTarget(p.name)) : resource) : undefined;
    return { name: p.name, type: kind === 'amount' || kind === 'limit' ? 'number' : p.type, kind, ...(ref ? { ref } : {}), required: p.required };
  });
  const money = params.find((p) => p.kind === 'amount')?.name;
  const op: Operation = {
    id: `${system}.${action}`,
    system,
    description: tool.description || tool.name,
    class: cls,
    resource,
    sensitivity: 'restricted',
    reversible: cls === 'read' || cls === 'search' || cls === 'export',
    external: cls === 'send' || cls === 'pay' || cls === 'admin' || !match,
    bulk: cls === 'search' || cls === 'export' || !match,
    ...(money ? { moneyParam: money } : {}),
    params,
  };
  return { op, confidence: { class: match ? 'medium' : 'low', sensitivity: 'low', reversible: 'low', external: 'low' } };
}

/**
 * Make a valid catalog from parts: ids are tidied and every system gets an owner role.
 * No people are invented: `people` are the role holders the user named, and a role
 * without a name stays a gap the badge will report.
 */
export function buildCatalog(companyName: string, systems: readonly Partial<SystemSpec>[], operations: readonly Operation[], people: readonly { role: string; name: string }[] = []): Catalog {
  const ops: Operation[] = [];
  const seen = new Set<string>();
  for (const raw of operations) {
    const system = slug(raw.system || raw.id.split('.')[0]);
    const action = slug(raw.id.includes('.') ? raw.id.split('.').slice(1).join('_') : raw.id);
    const id = `${system}.${action}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const params = (raw.params ?? []).slice(0, 12).map((p) => ({ ...p, name: p.name.replace(/[^A-Za-z0-9_]/g, '_') }));
    const moneyParam = raw.moneyParam && params.some((p) => p.name === raw.moneyParam) ? raw.moneyParam : params.find((p) => p.kind === 'amount')?.name;
    ops.push({ ...raw, id, system, resource: slug(raw.resource || 'records'), description: (raw.description || id).slice(0, 240), params, ...(moneyParam ? { moneyParam } : { moneyParam: undefined }) });
  }
  const systemIds = [...new Set(ops.map((o) => o.system))];
  const sys: SystemSpec[] = systemIds.map((id) => {
    const given = systems.find((s) => slug(s.id ?? '') === id);
    const title = id.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
    return { id, name: given?.name || title, holds: given?.holds, ownerRole: given?.ownerRole || `${title} Owner`, dataOwnerRole: given?.dataOwnerRole || given?.ownerRole || `${title} Owner` };
  });
  const name = companyName.trim().slice(0, 60) || 'Imported Company';
  return CatalogSchema.parse({
    company: { id: slug(name).replace(/_/g, '-').slice(0, 40) || 'imported', name },
    version: '1.0',
    systems: sys,
    operations: ops,
    directory: people.filter((p) => p.role.trim() && p.name.trim()).map((p) => ({ role: p.role.trim().slice(0, 80), name: p.name.trim().slice(0, 80) })),
  });
}
