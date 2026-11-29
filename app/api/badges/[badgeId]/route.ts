import { z } from 'zod';
import { BadgeSchema, verifyBadgeHash } from '@/lib/badge/schema';
import { fail, ok, readJson, withUser } from '@/lib/db/http';
import { isBadgeId, isRunId } from '@/lib/db/ids';
import { deleteBadge, getBadge, saveBadge } from '@/lib/db/repo';
import { MAX_BADGE_BYTES } from '@/lib/db/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ badgeId: string }> };

const SaveSchema = z.strictObject({
  badge: z.unknown(),
  addedTools: z.array(z.string().max(120)).max(60).optional(),
  runId: z.string().max(60).optional(),
  workspaceId: z.uuid().optional(),
  companyName: z.string().max(120).optional(),
});

/** GET /api/badges/<badgeId>: one badge from the registry. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { badgeId } = await context.params;
  return withUser(request, async ({ db }) => {
    if (!isBadgeId(badgeId)) return fail('NOT_FOUND');
    const badge = await getBadge(db, badgeId);
    return badge ? ok({ badge }) : fail('NOT_FOUND');
  });
}

/**
 * PUT /api/badges/<badgeId>: store a badge, or its next state: revoked,
 * expired, sent back for review, re-certified. The badge must be complete and
 * must match its own hash.
 */
export async function PUT(request: Request, context: Context): Promise<Response> {
  const { badgeId } = await context.params;
  return withUser(request, async ({ db, user }) => {
    if (!isBadgeId(badgeId)) return fail('NOT_FOUND');
    const body = await readJson(request, MAX_BADGE_BYTES + 20_000);
    if (!body.ok) return body.response;
    const input = SaveSchema.safeParse(body.value);
    if (!input.success) return fail('BAD_REQUEST', 'A badge is saved as "badge", with optional "addedTools", "runId", "workspaceId" and "companyName".');

    if (Buffer.byteLength(JSON.stringify(input.data.badge) ?? '', 'utf8') > MAX_BADGE_BYTES) return fail('TOO_LARGE');
    const badge = BadgeSchema.safeParse(input.data.badge);
    if (!badge.success) return fail('BAD_REQUEST', 'The badge is not valid.');
    if (badge.data.badgeId !== badgeId) return fail('BAD_REQUEST', 'The badge does not match the address it was sent to.');
    if (!verifyBadgeHash(badge.data)) return fail('BAD_REQUEST', 'The badge does not match its own hash, so it was not stored.');

    const saved = await saveBadge(db, user.id, badge.data, {
      ...(input.data.addedTools ? { addedTools: input.data.addedTools } : {}),
      ...(input.data.runId && isRunId(input.data.runId) ? { runId: input.data.runId } : {}),
      ...(input.data.workspaceId ? { workspaceId: input.data.workspaceId } : {}),
      ...(input.data.companyName !== undefined ? { companyName: input.data.companyName } : {}),
    });
    return ok({ badge: saved });
  });
}

/** DELETE /api/badges/<badgeId>: remove a badge from the registry. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const { badgeId } = await context.params;
  return withUser(request, async ({ db }) => {
    if (!isBadgeId(badgeId)) return fail('NOT_FOUND');
    return (await deleteBadge(db, badgeId)) ? ok({}) : fail('NOT_FOUND');
  });
}
