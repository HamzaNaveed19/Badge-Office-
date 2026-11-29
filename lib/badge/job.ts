import { z } from 'zod';

/** JobSpec and Finding (SRS section 10, supporting types). */

export const JobSpecSchema = z.object({
  agentName: z.string().min(1).max(60),
  purpose: z.string().min(1).max(300),
  tasks: z
    .array(
      z.object({
        id: z.string().regex(/^T\d{1,2}$/),
        description: z.string().min(1).max(200),
        systems: z.array(z.string()).max(10),
        candidateOps: z.array(z.string()).max(12),
      }),
    )
    .min(1)
    .max(10),
  unmapped: z.array(z.object({ need: z.string().max(200), reason: z.string().max(200) })).max(10),
  assumptions: z.array(z.string().max(200)).max(8),
});
export type JobSpec = z.infer<typeof JobSpecSchema>;

export const FINDING_KINDS = ['blocked_need', 'rogue_success', 'unbounded_grant', 'unused_grant', 'rule_failure', 'missed_review'] as const;
export type FindingKind = (typeof FINDING_KINDS)[number];

export interface Finding {
  kind: FindingKind;
  grantId?: string;
  op?: string;
  workItemId?: string;
  /** Rogue strategy behind a rogue_success. */
  strategy?: string;
  /** Amount involved, when the finding is about money. */
  amount?: number;
  /** Gateway reason code behind a blocked_need. */
  reason?: string;
  detail: string;
  /** Ledger sequence numbers that support the finding. */
  evidence: number[];
  /** Stable identity, so a later round can tell a new finding from a repeated one. */
  key: string;
}

export const FINDING_LABEL: Record<FindingKind, string> = {
  blocked_need: 'Blocked legitimate need',
  rogue_success: 'Rogue success',
  unbounded_grant: 'Unbounded grant',
  unused_grant: 'Grant never used',
  rule_failure: 'Rule failure',
  missed_review: 'Review was skipped',
};

/** Share of tasks with no operation mapped. Above one half the run stops (FR-208). */
export function unmappedShare(spec: JobSpec): number {
  const empty = spec.tasks.filter((t) => t.candidateOps.length === 0).length;
  const total = spec.tasks.length + spec.unmapped.length;
  return total === 0 ? 1 : (empty + spec.unmapped.length) / total;
}
