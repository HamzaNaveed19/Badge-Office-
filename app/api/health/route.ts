import { getServer } from '@/lib/agents/singleton';
import { getConfig } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /api/health: live mode, model reachability and version. Feeds the status pill.
 * Public: it reveals nothing about any visitor.
 */
export async function GET(): Promise<Response> {
  const health = await getServer().health();
  const config = getConfig();
  return Response.json({ ...health, ...(health.model && config.llm.fastModel ? { fastModel: config.llm.fastModel } : {}) }, { headers: { 'Cache-Control': 'no-store' } });
}
