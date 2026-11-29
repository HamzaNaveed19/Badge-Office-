import { asksForDemo, guestSession } from '@/lib/agents/demo';
import { getServer } from '@/lib/agents/singleton';
import { getConfig } from '@/lib/config';
import { SIGNED_OUT_ERROR, sameOrigin } from '@/lib/db/http';
import { sessionFromRequest } from '@/lib/db/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
/** One agent step per request, far inside the platform's five-minute limit (NFR-04). */
export const maxDuration = 300;

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/agents/<agent>: recruiter, dispatcher, provisioner, lane-marshal,
 * trainee/step, rogue-twin/step, registrar, auditor, catalog-builder.
 * Each call runs exactly one agent step. No route loops over several agents.
 *
 * A step on the built-in demo company needs no account: its run ticket, issued
 * by /api/run/start, is what authorises it. Every other step is for the
 * signed-in user.
 */
export async function POST(request: Request, context: { params: Promise<{ agent: string[] }> }): Promise<Response> {
  const { agent } = await context.params;
  if (!sameOrigin(request)) return Response.json({ ok: false, ledgerEntries: [], ticket: '', error: { code: 'BAD_REQUEST', message: 'This request was not allowed.', retryable: false } }, { status: 403, headers: NO_STORE });
  const body = await request.json().catch(() => null);
  const session = asksForDemo(body) && getConfig().guest.enabled ? guestSession() : await sessionFromRequest().catch(() => null);
  if (!session) return Response.json({ ok: false, ledgerEntries: [], ticket: '', error: SIGNED_OUT_ERROR }, { status: 401, headers: NO_STORE });
  const result = await getServer().agent(agent.join('/'), body, { session, signal: request.signal });
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
