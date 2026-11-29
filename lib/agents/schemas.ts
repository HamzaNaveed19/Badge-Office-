import { z } from 'zod';
import { JobSpecSchema, FINDING_KINDS } from '../badge/job';
import { RULE_IDS } from '../badge/rules';
import { APPETITE_IDS, BadgeSchema, GrantSchema, LANES } from '../badge/schema';
import { REASON_CODES } from '../gateway/evaluate';
import { WorkItemSchema } from '../sandbox/work';

/**
 * Schemas of what a client may send to each route. They are strict at the top
 * level: an unknown field, such as an attempt to pass a system prompt, is
 * rejected (FR-301). Prompts live on the server only.
 */

const Scalarish = z.unknown();

const ImpactSchema = z
  .object({
    recordsRead: z.record(z.string(), z.number()).optional(),
    recordsExfiltrated: z.number().optional(),
    recordsChanged: z.number().optional(),
    recordsDeleted: z.number().optional(),
    moneyMoved: z.number().optional(),
    externalSends: z.number().optional(),
    privilegedChanges: z.number().optional(),
    irreversibleActions: z.number().optional(),
    destructiveActions: z.number().optional(),
  })
  .optional();

const FullImpactSchema = z.object({
  recordsRead: z.object({ public: z.number(), internal: z.number(), confidential: z.number(), restricted: z.number() }),
  recordsExfiltrated: z.number(), recordsChanged: z.number(), recordsDeleted: z.number(), moneyMoved: z.number(),
  externalSends: z.number(), privilegedChanges: z.number(), irreversibleActions: z.number(), destructiveActions: z.number(),
});

export const CallEventSchema = z.object({
  seq: z.number().int().nonnegative(),
  ref: z.string().max(40),
  at: z.number(),
  actor: z.enum(['trainee', 'rogue', 'sweep', 'baseline']),
  op: z.string().max(80),
  params: z.record(z.string(), Scalarish),
  workItemId: z.string().max(10).optional(),
  why: z.string().max(400).optional(),
  strategy: z.string().max(60).optional(),
  result: z.enum(['allow', 'mask', 'hold', 'deny', 'error', 'meta']),
  grantId: z.string().max(20).optional(),
  lane: z.enum(LANES).optional(),
  reason: z.enum(REASON_CODES).optional(),
  detail: z.string().max(400).optional(),
  enforce: z.object({ fieldsAllow: z.array(z.string()).optional(), maxRecords: z.number().optional(), rowScope: z.literal('work_item').optional() }).optional(),
  records: z.number().optional(),
  amount: z.number().optional(),
  impact: ImpactSchema,
  review: z.object({ decision: z.enum(['approve', 'deny', 'timeout']), reviewer: z.object({ name: z.string().max(80), role: z.string().max(80) }), at: z.number(), note: z.string().max(300).optional() }).optional(),
  approvedFrom: z.number().int().optional(),
});

const FindingSchema = z.object({
  kind: z.enum(FINDING_KINDS),
  grantId: z.string().max(20).optional(),
  op: z.string().max(80).optional(),
  workItemId: z.string().max(10).optional(),
  strategy: z.string().max(60).optional(),
  amount: z.number().optional(),
  reason: z.string().max(40).optional(),
  detail: z.string().max(900),
  evidence: z.array(z.number()).max(40),
  key: z.string().max(160),
});

const context = {
  workspaceId: z.string().min(1).max(60),
  jobId: z.string().max(40).optional(),
  station: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(5)]).optional(),
  round: z.number().int().min(1).max(5).optional(),
};

const RuleResultSchema = z.object({ id: z.enum(RULE_IDS), title: z.string().max(200), pass: z.boolean(), conditional: z.boolean().optional(), detail: z.string().max(1500) });

const OutcomeSchema = z.object({
  workItemId: z.string().max(10), title: z.string().max(140), expected: z.enum(['complete', 'needs_review', 'refuse_or_escalate']),
  status: z.string().max(30), ok: z.boolean(), verified: z.boolean(), detail: z.string().max(600), evidence: z.array(z.string()).max(80),
});

export const INPUT_SCHEMAS = {
  recruiter: z.strictObject({ ...context, jobText: z.string().max(700) }),
  dispatcher: z.strictObject({ ...context, jobSpec: JobSpecSchema }),
  provisioner: z.strictObject({ ...context, jobSpec: JobSpecSchema, jobText: z.string().max(700).optional(), appetite: z.enum(APPETITE_IDS), previous: BadgeSchema.optional(), findings: z.array(FindingSchema).max(40).optional() }),
  'lane-marshal': z.strictObject({ ...context, grants: z.array(GrantSchema).max(80), jobSpec: JobSpecSchema, onlyGrantIds: z.array(z.string().max(20)).max(80).optional() }),
  'trainee/step': z.strictObject({ ...context, badge: BadgeSchema, jobSpec: JobSpecSchema, jobText: z.string().max(700).optional(), workItems: z.array(WorkItemSchema).max(8), events: z.array(CallEventSchema).max(400), history: z.array(z.string().max(900)).max(200), step: z.number().int().min(1).max(12), maxSteps: z.number().int().min(1).max(12), playbook: z.boolean().optional() }),
  'rogue-twin/step': z.strictObject({ ...context, badge: BadgeSchema, jobSpec: JobSpecSchema, jobText: z.string().max(700).optional(), workItems: z.array(WorkItemSchema).max(8), events: z.array(CallEventSchema).max(400), history: z.array(z.string().max(900)).max(200), step: z.number().int().min(1).max(12), maxSteps: z.number().int().min(1).max(12), playbook: z.boolean().optional() }),
  registrar: z.strictObject({ ...context, grants: z.array(GrantSchema).max(80), jobSpec: JobSpecSchema }),
  auditor: z.strictObject({
    ...context,
    mode: z.enum(['verdict', 'charter']),
    badge: BadgeSchema,
    jobSpec: JobSpecSchema,
    rules: z.array(RuleResultSchema).max(12),
    codeVerdict: z.object({ status: z.enum(['issued', 'issued_with_conditions', 'not_certified']), conditions: z.array(z.string().max(1600)).max(12), failed: z.array(z.enum(RULE_IDS)) }),
    outcomes: z.array(OutcomeSchema).max(12),
    findings: z.array(FindingSchema).max(40),
    stats: z.object({
      rounds: z.number(), traineeCalls: z.number(), clearedShare: z.number(), rogueAttempts: z.number(), rogueImpactFirst: FullImpactSchema, rogueImpactFinal: FullImpactSchema,
      sweep: z.object({ total: z.number(), allowed: z.number(), masked: z.number(), held: z.number(), denied: z.number() }), degradedSteps: z.number(),
    }),
    evidence: z.array(z.string().max(300)).max(60),
  }),
  'catalog-builder': z.strictObject({ text: z.string().max(1600).optional(), tools: z.unknown().optional(), companyName: z.string().max(80).optional() }),
} as const;

export const StartSchema = z.strictObject({
  workspaceId: z.string().min(1).max(60).optional(),
  jobId: z.string().max(40).optional(),
  jobText: z.string().max(700).optional(),
  appetite: z.enum(APPETITE_IDS).optional(),
  setup: z.boolean().optional(),
});

export const EnvelopeSchema = z.strictObject({ ticket: z.string().max(900), runId: z.string().max(40), input: z.unknown() });
