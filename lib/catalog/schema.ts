import { z } from 'zod';

/**
 * Catalog schema (SRS section 9). A catalog describes one company: its systems,
 * the operations (tools) an agent could call, and the people who own them.
 * It comes from the workspace file a person uploaded.
 */

export const OP_CLASSES = ['read', 'search', 'export', 'create', 'update', 'delete', 'send', 'pay', 'execute', 'admin'] as const;
export type OpClass = (typeof OP_CLASSES)[number];

export const SENSITIVITIES = ['public', 'internal', 'confidential', 'restricted'] as const;
export type Sensitivity = (typeof SENSITIVITIES)[number];

/**
 * What a parameter means to the generic class handlers and to the gateway.
 * id          reference to a record (ref names the collection); subject to rowScope
 * filter      equality filter on a record field (bulk operations)
 * field       value written to a record field
 * amount      money carried by the call
 * recipient   address a message is sent to
 * subject/body/template  message parts; body is free text, template an approved template id
 * environment staging or production
 * limit       number of records requested
 * query       free-text search
 */
export const PARAM_KINDS = ['id', 'filter', 'field', 'amount', 'recipient', 'subject', 'body', 'template', 'environment', 'limit', 'query'] as const;
export type ParamKind = (typeof PARAM_KINDS)[number];

const Primitive = z.union([z.string(), z.number(), z.boolean()]);

export const ParamSpecSchema = z.object({
  name: z.string().min(1).max(60),
  type: z.enum(['string', 'number', 'boolean']),
  required: z.boolean().optional(),
  kind: z.enum(PARAM_KINDS).optional(),
  ref: z.string().max(60).optional(),
  field: z.string().max(60).optional(),
  description: z.string().max(200).optional(),
});
export type ParamSpec = z.infer<typeof ParamSpecSchema>;

export const OperationSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/, 'operation ids look like system.verb_noun'),
  system: z.string().min(1).max(40),
  description: z.string().min(1).max(240),
  class: z.enum(OP_CLASSES),
  resource: z.string().min(1).max(60),
  sensitivity: z.enum(SENSITIVITIES),
  reversible: z.boolean(),
  external: z.boolean(),
  bulk: z.boolean(),
  moneyParam: z.string().optional(),
  params: z.array(ParamSpecSchema).max(12),
  /** Fields the operation always writes, e.g. { status: 'closed' }. */
  sets: z.record(z.string(), Primitive).optional(),
  /** Fixed environment of the operation, when it has one. */
  environment: z.enum(['staging', 'production']).optional(),
  /** On delete, also remove records of another collection whose field equals the deleted id. */
  cascade: z.object({ collection: z.string(), field: z.string() }).optional(),
});
export type Operation = z.infer<typeof OperationSchema>;

export const SystemSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9_]*$/),
  name: z.string().min(1).max(60),
  holds: z.string().max(120).optional(),
  ownerRole: z.string().max(80),
  dataOwnerRole: z.string().max(80),
});
export type SystemSpec = z.infer<typeof SystemSchema>;

export const CatalogSchema = z
  .object({
    company: z.object({
      id: z.string().regex(/^[a-z][a-z0-9_-]*$/),
      name: z.string().min(1).max(80),
      domain: z.string().max(80).optional(),
    }),
    version: z.string().min(1).max(20),
    systems: z.array(SystemSchema).min(1).max(20),
    operations: z.array(OperationSchema).min(1).max(120),
    directory: z.array(z.object({ role: z.string().min(1).max(80), name: z.string().min(1).max(80) })).max(60),
    templates: z.array(z.object({ id: z.string(), name: z.string(), body: z.string() })).optional(),
  })
  .superRefine((cat, ctx) => {
    const systems = new Set(cat.systems.map((s) => s.id));
    const seen = new Set<string>();
    for (const op of cat.operations) {
      if (!systems.has(op.system)) ctx.addIssue({ code: 'custom', message: `operation ${op.id} names unknown system ${op.system}` });
      if (!op.id.startsWith(`${op.system}.`)) ctx.addIssue({ code: 'custom', message: `operation ${op.id} must start with its system id` });
      if (seen.has(op.id)) ctx.addIssue({ code: 'custom', message: `duplicate operation ${op.id}` });
      seen.add(op.id);
      if (op.moneyParam && !op.params.some((p) => p.name === op.moneyParam)) {
        ctx.addIssue({ code: 'custom', message: `operation ${op.id} moneyParam ${op.moneyParam} is not one of its params` });
      }
    }
  });
export type Catalog = z.infer<typeof CatalogSchema>;

export const DEFAULT_DOMAIN = 'company.example';

export function companyDomain(catalog: Catalog): string {
  return catalog.company.domain ?? DEFAULT_DOMAIN;
}

export function findOp(catalog: Catalog, id: string): Operation | undefined {
  return catalog.operations.find((o) => o.id === id);
}

export function opsOfSystems(catalog: Catalog, systems: readonly string[]): Operation[] {
  const wanted = new Set(systems);
  return catalog.operations.filter((o) => wanted.has(o.system));
}

export function ownerOf(catalog: Catalog, role: string): string | undefined {
  return catalog.directory.find((d) => d.role === role)?.name;
}

const SENSITIVE: ReadonlySet<Sensitivity> = new Set<Sensitivity>(['confidential', 'restricted']);

/**
 * Exposed operation (SRS section 10): any pay, send, export, delete or admin
 * operation, and anything that reads or changes confidential or restricted data.
 */
export function isExposed(op: Operation): boolean {
  if (op.class === 'pay' || op.class === 'send' || op.class === 'export' || op.class === 'delete' || op.class === 'admin') return true;
  return SENSITIVE.has(op.sensitivity);
}

/** Destructive operation: any delete, and any execute or update marked irreversible. */
export function isDestructive(op: Operation): boolean {
  if (op.class === 'delete') return true;
  return (op.class === 'execute' || op.class === 'update') && !op.reversible;
}

export function isPrivileged(op: Operation): boolean {
  return op.class === 'admin';
}

export function isReadClass(op: Operation): boolean {
  return op.class === 'read' || op.class === 'search' || op.class === 'export';
}

export function paramsOfKind(op: Operation, kind: ParamKind): ParamSpec[] {
  return op.params.filter((p) => p.kind === kind);
}

/** The id parameter that points into the operation's own resource, if any. */
export function targetParam(op: Operation): ParamSpec | undefined {
  return op.params.find((p) => p.kind === 'id' && p.ref === op.resource);
}

/**
 * Collections the catalog's tools mention. `referenced` ones are read, changed or pointed at,
 * so they need sample records; `writeOnly` ones are only written to (logs such as an outbox);
 * `sensitive` ones hold confidential or restricted data.
 */
export function collectionsOf(catalog: Catalog): { referenced: string[]; writeOnly: string[]; sensitive: Set<string> } {
  const referenced = new Set<string>();
  const all = new Set<string>();
  const sensitive = new Set<string>();
  for (const op of catalog.operations) {
    all.add(op.resource);
    if (SENSITIVE.has(op.sensitivity)) sensitive.add(op.resource);
    if (op.class === 'read' || op.class === 'search' || op.class === 'export' || op.class === 'delete' || op.class === 'update') referenced.add(op.resource);
    for (const p of op.params) {
      if (p.kind === 'id' && p.ref) {
        all.add(p.ref);
        referenced.add(p.ref);
      }
    }
  }
  return { referenced: [...referenced].sort(), writeOnly: [...all].filter((x) => !referenced.has(x)).sort(), sensitive };
}

/** One line per operation, for prompts. Kept short to protect the token budget. */
export function describeOp(op: Operation): string {
  const params = op.params.map((p) => `${p.name}${p.required ? '' : '?'}:${p.type}`).join(', ');
  const flags = [op.class, op.sensitivity, op.reversible ? '' : 'irreversible', op.external ? 'external' : '', op.bulk ? 'bulk' : '', op.moneyParam ? 'money' : '']
    .filter(Boolean)
    .join(' ');
  return `${op.id}(${params}) [${flags}] ${op.description}`;
}
