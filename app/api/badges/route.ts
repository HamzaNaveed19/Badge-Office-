import { ok, withUser } from '@/lib/db/http';
import { listBadges } from '@/lib/db/repo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/badges: the signed-in user's registry of signed badges, newest first. */
export async function GET(request: Request): Promise<Response> {
  return withUser(request, async ({ db }) => ok({ badges: await listBadges(db) }));
}
