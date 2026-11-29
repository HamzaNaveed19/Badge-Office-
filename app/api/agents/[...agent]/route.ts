import { guestStep } from '@/lib/agents/guest-route';
import { getServer } from '@/lib/agents/singleton';
import { sameOrigin, tooLarge } from '@/lib/guard/request';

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
 * Its run ticket, issued by /api/run/start, is what authorises a step. A run
 * on a visitor's own company carries the company file with every step.
 */
export async function POST(request: Request, context: { params: Promise<{ agent: string[] }> }): Promise<Response> {
  const { agent } = await context.params;
  if (!sameOrigin(request)) return Response.json({ ok: false, ledgerEntries: [], ticket: '', error: { code: 'BAD_REQUEST', message: 'This request was not allowed.', retryable: false } }, { status: 403, headers: NO_STORE });
  if (tooLarge(request)) return Response.json({ ok: false, ledgerEntries: [], ticket: '', error: { code: 'INPUT_REJECTED', message: 'This request is too large. A company file can be at most 1.5 MB.', retryable: false } }, { status: 413, headers: NO_STORE });
  const body = await request.json().catch(() => null);
  const result = await guestStep(getServer(), agent.join('/'), body, request.signal);
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
