import { getServer } from '@/lib/agents/singleton';
import { getConfig } from '@/lib/config';
import { databaseHealth, signedIn } from '@/lib/db/health';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/health: live mode, model reachability and version, plus whether the
 * database answers and whether this visitor is signed in. Feeds the status pill.
 * Public: it reveals nothing about any account.
 */
export async function GET(): Promise<Response> {
  const [health, database, isSignedIn] = await Promise.all([getServer().health(), databaseHealth(), signedIn()]);
  const config = getConfig();
  return Response.json(
    { ...health, ...(health.model && config.llm.fastModel ? { fastModel: config.llm.fastModel } : {}), database, signedIn: isSignedIn, guestRuns: config.guest.enabled },
    { headers: { 'Cache-Control': 'no-store' } },
  );
}
