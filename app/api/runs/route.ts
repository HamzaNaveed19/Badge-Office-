import { ok, withUser } from '@/lib/db/http';
import { listRuns } from '@/lib/db/repo';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** GET /api/runs: the signed-in user's runs, newest first, without their contents. */
export async function GET(request: Request): Promise<Response> {
  return withUser(request, async ({ db }) => ok({ runs: await listRuns(db) }));
}
