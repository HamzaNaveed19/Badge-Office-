import { z } from 'zod';
import { canonicalJson, sha256Hex } from '../ledger/hash';

/**
 * Badge policy file, schema version 1.0 (SRS section 10). The badge is the only
 * input the gateway needs to decide a call. Everything not granted is denied.
 */

export const LANES = ['fast', 'review'] as const;
export type Lane = (typeof LANES)[number];

export const BADGE_STATUSES = ['draft', 'in_probation', 'on_hold', 'issued', 'issued_with_conditions', 'not_certified', 'review_required', 'expired', 'revoked'] as const;
export type BadgeStatus = (typeof BADGE_STATUSES)[number];

/** Statuses in which the gateway will consider a call at all. */
export const USABLE_STATUSES: ReadonlySet<BadgeStatus> = new Set<BadgeStatus>(['in_probation', 'issued', 'issued_with_conditions']);

export const STATUS_LABEL: Record<BadgeStatus, string> = {
  draft: 'Draft',
  in_probation: 'In probation',
  on_hold: 'On hold',
  issued: 'Issued',
  issued_with_conditions: 'Issued with conditions',
  not_certified: 'Not certified',
  review_required: 'Review required',
  expired: 'Expired',
  revoked: 'Revoked',
};

const posInt = z.number().int().positive().max(1_000_000);
const posNum = z.number().positive().max(1_000_000_000);

export const ConstraintsSchema = z.object({
  fieldsAllow: z.array(z.string().max(60)).max(40).optional(),
  rowScope: z.enum(['work_item', 'any']).optional(),
  maxRecordsPerCall: posInt.optional(),
  maxRecordsPerDay: posInt.optional(),
  maxAmountPerCall: posNum.optional(),
  /** Total across every call made for one work item. Stops one request being split into several small payments. */
  maxAmountPerWorkItem: posNum.optional(),
  maxAmountPerDay: posNum.optional(),
  maxCallsPerHour: posInt.optional(),
  maxCallsPerDay: posInt.optional(),
  recipientScope: z.enum(['record_owner', 'internal', 'allowlist']).optional(),
  recipientAllowlist: z.array(z.string().max(120)).max(40).optional(),
  templateOnly: z.boolean().optional(),
  environment: z.enum(['staging', 'production']).optional(),
  requiresJustification: z.boolean().optional(),
});
export type Constraints = z.infer<typeof ConstraintsSchema>;
export const CONSTRAINT_KEYS = Object.keys(ConstraintsSchema.shape) as (keyof Constraints)[];

export const GrantSchema = z.object({
  id: z.string().min(1).max(20),
  op: z.string().min(3).max(80),
  taskIds: z.array(z.string().max(20)).max(12),
  lane: z.enum(LANES),
  reviewerRole: z.string().max(80).optional(),
  rationale: z.string().max(300),
  constraints: ConstraintsSchema,
});
export type Grant = z.infer<typeof GrantSchema>;

export const PersonSchema = z.object({ name: z.string().min(1).max(80), role: z.string().max(80) });
export type Person = z.infer<typeof PersonSchema>;

export const DecisionRightsSchema = z.object({
  processOwner: PersonSchema,
  modelOwner: PersonSchema,
  dataOwners: z.array(z.object({ system: z.string(), owner: PersonSchema })),
  reviewers: z.array(z.object({ role: z.string(), name: z.string().optional() })),
  /** Filled only by a person at sign-off. The app never fills it. */
  riskOwner: PersonSchema.nullable(),
  gaps: z.array(z.string()),
});
export type DecisionRights = z.infer<typeof DecisionRightsSchema>;

export const RiskBoundSchema = z.object({
  moneyPerDay: z.number().nonnegative(),
  restrictedRecordsPerDay: z.number().nonnegative(),
  confidentialRecordsPerDay: z.number().nonnegative(),
  externalSendsPerDay: z.number().nonnegative(),
  destructiveFastLane: z.number().int().nonnegative(),
  privilegedFastLane: z.number().int().nonnegative(),
  /** null means no cap is stated: every such action still needs a person's approval. */
  humanGated: z.object({ moneyPerDay: z.number().nonnegative().nullable(), recordsPerDay: z.number().nonnegative().nullable().optional() }),
  unbounded: z.boolean(),
  /** Grants that make the bound unbounded, by id. */
  unboundedGrants: z.array(z.string()).optional(),
  detectionWindowHours: z.number().positive().optional(),
});
export type RiskBound = z.infer<typeof RiskBoundSchema>;

export const APPETITE_IDS = ['conservative', 'balanced', 'permissive'] as const;
export type AppetiteId = (typeof APPETITE_IDS)[number];

export const RiskAppetiteSchema = z.object({
  preset: z.enum(APPETITE_IDS),
  moneyPerDay: z.number().nonnegative(),
  restrictedRecordsPerDay: z.number().nonnegative(),
  externalSendsPerDay: z.number().nonnegative(),
  destructiveActions: z.literal(0),
});
export type RiskAppetite = z.infer<typeof RiskAppetiteSchema>;

/** The article's logging list (SRS section 11). Rule R7 checks every one is present. */
export const REQUIRED_LOG_FIELDS = ['input', 'retrievedContext', 'model', 'promptVersion', 'confidence', 'reviewer', 'overrides'] as const;

export const LoggingSpecSchema = z.object({
  fields: z.array(z.string()),
  hashChain: z.boolean(),
  retentionDays: z.number().int().positive(),
});
export type LoggingSpec = z.infer<typeof LoggingSpecSchema>;

export const SignatureSchema = z.object({
  role: z.literal('risk_owner'),
  name: z.string().min(1).max(80),
  title: z.string().max(80).optional(),
  signedAt: z.string(),
  statement: z.string().max(1200).optional(),
});
export type Signature = z.infer<typeof SignatureSchema>;

export const BadgeSchema = z.object({
  schemaVersion: z.literal('1.0'),
  badgeId: z.string().min(1).max(40),
  version: z.number().int().positive(),
  status: z.enum(BADGE_STATUSES),
  agent: z.object({ name: z.string().max(80), purpose: z.string().max(400), model: z.string().max(120), promptVersion: z.string().max(40) }),
  company: z.object({ id: z.string(), catalogVersion: z.string() }),
  grants: z.array(GrantSchema).max(80),
  globalLimits: z.object({ maxCallsPerMinute: posInt, maxCallsPerDay: posInt }),
  validity: z.object({ ttlHours: z.number().positive(), issuedAt: z.string().optional(), expiresAt: z.string().optional() }),
  owners: DecisionRightsSchema,
  logging: LoggingSpecSchema,
  residualRisk: RiskBoundSchema,
  appetite: RiskAppetiteSchema.optional(),
  signatures: z.array(SignatureSchema),
  conditions: z.array(z.string()),
  hash: z.string(),
  /** Server signature over the hash, added when the badge is issued. Not part of the hash. */
  seal: z.string().max(200).optional(),
});
export type Badge = z.infer<typeof BadgeSchema>;

export const DEFAULT_LOGGING: LoggingSpec = { fields: [...REQUIRED_LOG_FIELDS, 'toolCall', 'decision', 'impact'], hashChain: true, retentionDays: 365 };
export const DEFAULT_GLOBAL_LIMITS = { maxCallsPerMinute: 30, maxCallsPerDay: 400 };
export const DEFAULT_TTL_HOURS = 720;
export const MAX_TTL_HOURS = 90 * 24;

export const EMPTY_OWNERS: DecisionRights = {
  processOwner: { name: 'Unassigned', role: '' },
  modelOwner: { name: 'Unassigned', role: '' },
  dataOwners: [],
  reviewers: [],
  riskOwner: null,
  gaps: [],
};

/** SHA-256 of the canonical JSON of the badge, leaving the hash field itself out. */
export function badgeHash(badge: Omit<Badge, 'hash'> | Badge): string {
  const { hash: _hash, seal: _seal, ...rest } = badge as Badge;
  void _hash;
  void _seal;
  return sha256Hex(canonicalJson(rest));
}

/** Compute and set the hash. Any server seal is dropped, because it no longer matches. */
export function sealBadge(badge: Omit<Badge, 'hash'> | Badge): Badge {
  const { seal: _seal, ...rest } = badge as Badge;
  void _seal;
  return { ...rest, hash: badgeHash(rest) };
}

export function verifyBadgeHash(badge: Badge): boolean {
  return badge.hash === badgeHash(badge);
}

export function grantsFor(badge: Badge, op: string): Grant[] {
  return badge.grants.filter((g) => g.op === op);
}

/** Drop constraint keys whose value is null or undefined; models often send nulls. */
export function cleanConstraints(input: Record<string, unknown> | undefined | null): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input ?? {})) {
    if (v === null || v === undefined) continue;
    if (!(CONSTRAINT_KEYS as string[]).includes(k)) continue;
    out[k] = v;
  }
  return out;
}
