import { asksForDemo } from '@/lib/agents/demo';
import { guestStart } from '@/lib/agents/guest-route';
import { getGuestMeter, getServer } from '@/lib/agents/singleton';
import { getConfig } from '@/lib/config';
import { SIGNED_OUT_ERROR, clientAddress, sameOrigin } from '@/lib/db/http';
import { sessionFromRequest } from '@/lib/db/session';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/run/start: screen the input, check the allowance and live mode,
 * and return signed run tickets. No model call.
 *
 * A run on the built-in demo company needs no account. Every other run is for
 * the signed-in user, on one of their own workspaces.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return Response.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'This request was not allowed.', retryable: false } }, { status: 403, headers: NO_STORE });
  const body = await request.json().catch(() => null);
  const address = clientAddress(request);

  if (asksForDemo(body)) {
    const config = getConfig();
    if (!config.guest.enabled) return Response.json({ ok: false, error: SIGNED_OUT_ERROR }, { status: 401, headers: NO_STORE });
    const result = await guestStart(getServer(), config, getGuestMeter(), body, {
      cookie: request.headers.get('cookie'),
      address,
      secure: config.appUrl.startsWith('https://'),
      now: Date.now(),
    });
    const headers = new Headers(NO_STORE);
    if (result.setCookie) headers.append('Set-Cookie', result.setCookie);
    return Response.json(result.body, { status: result.status, headers });
  }

  const session = await sessionFromRequest().catch(() => null);
  if (!session) return Response.json({ ok: false, error: SIGNED_OUT_ERROR }, { status: 401, headers: NO_STORE });
  const result = await getServer().start(body, { session, address });
  return Response.json(result.body, { status: result.status, headers: NO_STORE });
}
