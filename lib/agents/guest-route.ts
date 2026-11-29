import type { AppConfig } from '../config';
import { guestPassCookie, readGuestPass, type GuestMeter } from '../guard/guest-pass';
import { guestSession } from './demo';
import type { ApiError, StartOutput } from './protocol';
import type { BadgeOfficeServer, HttpResult } from './server';

/**
 * Starting a run for a visitor with no account. Kept apart from the route file
 * so it can be tested without a web server: the route only reads the request
 * and writes the response.
 */

export interface GuestRequest {
  /** The request's Cookie header. */
  cookie: string | null;
  address?: string;
  /** True when the app is served over https, so the cookie can be marked Secure. */
  secure: boolean;
  now: number;
}

export type GuestStartResult = HttpResult<{ ok: true; output: StartOutput } | { ok: false; error: ApiError }> & {
  /** Set-Cookie value to send back, present only when a run was started. */
  setCookie?: string;
};

export const GUEST_DAY_FULL =
  'Today’s live runs without an account are used up. The recorded run is still there to watch, live runs open again tomorrow, and an account has its own allowance.';

export async function guestStart(server: BadgeOfficeServer, config: AppConfig, meter: GuestMeter, body: unknown, request: GuestRequest): Promise<GuestStartResult> {
  if ((await meter.count(request.now)) >= config.guest.runsPerDay) {
    return { status: 429, body: { ok: false, error: { code: 'DAILY_LIMIT', message: GUEST_DAY_FULL, retryable: true } } };
  }
  const pass = readGuestPass(request.cookie, config.ticketSecret, request.now);
  let started = false;
  const session = guestSession({
    used: pass.runs,
    limit: config.guest.runsPerBrowserPerDay,
    onStart: async () => {
      started = true;
      await meter.add(request.now);
    },
  });
  const result = await server.start(body, { session, address: request.address });
  if (!started) return result;
  return { ...result, setCookie: guestPassCookie({ day: pass.day, runs: pass.runs + 1 }, config.ticketSecret, request.secure) };
}
