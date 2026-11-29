import { guestStart } from '@/lib/agents/guest-route';
import { getGuestMeter, getServer } from '@/lib/agents/singleton';
import { getConfig } from '@/lib/config';
import { clientAddress, sameOrigin, tooLarge } from '@/lib/guard/request';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' };

/**
 * POST /api/run/start: screen the input, check the allowance and live mode,
 * and return signed run tickets. No model call.
 *
 * No sign-in: a run is on the built-in demo company, or on a company file the
 * visitor sends with the request, which is checked and never stored.
 */
export async function POST(request: Request): Promise<Response> {
  if (!sameOrigin(request)) return Response.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'This request was not allowed.', retryable: false } }, { status: 403, headers: NO_STORE });
  if (tooLarge(request)) return Response.json({ ok: false, error: { code: 'INPUT_REJECTED', message: 'This request is too large. A company file can be at most 1.5 MB.', retryable: false } }, { status: 413, headers: NO_STORE });
  const body = await request.json().catch(() => null);
  const config = getConfig();
  const result = await guestStart(getServer(), config, getGuestMeter(), body, {
    cookie: request.headers.get('cookie'),
    address: clientAddress(request),
    secure: config.appUrl.startsWith('https://'),
    now: Date.now(),
  });
  const headers = new Headers(NO_STORE);
  if (result.setCookie) headers.append('Set-Cookie', result.setCookie);
  return Response.json(result.body, { status: result.status, headers });
}
