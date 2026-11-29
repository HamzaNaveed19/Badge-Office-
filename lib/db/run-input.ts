import { z } from 'zod';
import { BadgeSchema, verifyBadgeHash, type Badge } from '../badge/schema';
import { CatalogSchema, type Catalog } from '../catalog/schema';
import { verifyChain } from '../ledger/ledger';
import { currentBadge, type RunState } from '../orchestrator/state';
import { MAX_CATALOG_BYTES, MAX_RUN_STATE_BYTES } from './types';

/**
 * Checks a run passes before it is stored. The browser holds a run while it
 * happens, so what arrives here is checked for shape and for internal
 * consistency: the ledger's hash chain must verify and a signed badge must
 * match its own hash.
 */

const PHASES = ['idle', 'running', 'awaiting_review', 'awaiting_signature', 'done', 'stopped', 'failed'] as const;
const FINAL_STATUSES = new Set(['issued', 'issued_with_conditions', 'not_certified']);

/** Only the fields the server reads are described; the rest of the state is kept as sent. */
const StateShape = z.looseObject({
  runId: z.string().min(4).max(60),
  phase: z.enum(PHASES),
  jobText: z.string().max(4000),
  appetite: z.string().max(40),
  companyName: z.string().max(200),
  workspaceId: z.string().max(60).optional(),
  jobId: z.string().max(60).optional(),
  jobName: z.string().max(200).optional(),
  model: z.string().max(200).optional(),
  startedAt: z.string().max(40).optional(),
  finishedAt: z.string().max(40).optional(),
  badges: z.array(z.looseObject({ badge: z.looseObject({ badgeId: z.string().max(80) }) })).max(12),
  ledger: z.array(z.looseObject({ seq: z.number().int(), hash: z.string().max(100), prevHash: z.string().max(100) })).max(4000),
  usage: z.looseObject({ calls: z.number(), promptTokens: z.number(), completionTokens: z.number() }),
});

export const SaveRunSchema = z.strictObject({
  state: z.unknown(),
  workspaceId: z.uuid().optional(),
  jobId: z.string().max(60).optional(),
  catalog: z.unknown().optional(),
});

export type CheckedRun =
  | { ok: true; state: RunState; catalog?: Catalog; /** Present when the run ended with a signed badge that belongs in the registry. */ badge?: Badge }
  | { ok: false; message: string; tooLarge?: boolean };

export function checkRun(runId: string, state: unknown, catalog: unknown): CheckedRun {
  const shape = StateShape.safeParse(state);
  if (!shape.success) {
    const issue = shape.error.issues[0];
    return { ok: false, message: `The run could not be read at ${issue?.path.join('.') || 'the top level'}.` };
  }
  if (shape.data.runId !== runId) return { ok: false, message: 'The run does not match the address it was sent to.' };
  if (Buffer.byteLength(JSON.stringify(state) ?? '', 'utf8') > MAX_RUN_STATE_BYTES) return { ok: false, tooLarge: true, message: 'This run is too large to store.' };
  const run = state as RunState;

  const chain = verifyChain(run.ledger);
  if (!chain.ok) return { ok: false, message: `The run's ledger does not verify at entry ${chain.brokenAt}, so it was not stored.` };

  let checkedCatalog: Catalog | undefined;
  if (catalog !== undefined && catalog !== null) {
    if (Buffer.byteLength(JSON.stringify(catalog) ?? '', 'utf8') > MAX_CATALOG_BYTES) return { ok: false, tooLarge: true, message: 'The company description is too large to store with the run.' };
    const parsed = CatalogSchema.safeParse(catalog);
    if (!parsed.success) return { ok: false, message: 'The company description sent with the run is not valid.' };
    checkedCatalog = parsed.data;
  }

  // A badge that claims to be signed and decided must be complete and must match its own hash.
  const current = currentBadge(run) as { status?: unknown; signatures?: unknown } | undefined;
  let badge: Badge | undefined;
  if (current && typeof current.status === 'string' && FINAL_STATUSES.has(current.status) && Array.isArray(current.signatures) && current.signatures.length > 0) {
    const parsed = BadgeSchema.safeParse(current);
    if (!parsed.success) return { ok: false, message: "The run's badge is not valid, so the run was not stored." };
    if (!verifyBadgeHash(parsed.data)) return { ok: false, message: "The run's badge does not match its own hash, so the run was not stored." };
    badge = parsed.data;
  }
  return { ok: true, state: run, ...(checkedCatalog ? { catalog: checkedCatalog } : {}), ...(badge ? { badge } : {}) };
}
