import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * How live runs by visitors with no account are counted. Two counters:
 *
 * 1. Per browser: a signed cookie holding today's date and a count. Clearing
 *    cookies resets it, so it only keeps an ordinary visitor from using up the
 *    day by accident.
 * 2. For all guests together: a meter. The one here lives in memory, so it is
 *    exact on one server and best effort across serverless instances.
 *
 * Neither is the real protection of the model key. That is the cap on model
 * calls inside every run ticket, the per-address limit and LIVE_MODE.
 */

export const GUEST_PASS_COOKIE = 'bo_guest';

export interface GuestPass {
  /** UTC date, YYYY-MM-DD. */
  day: string;
  /** Live runs started from this browser on that day. */
  runs: number;
}

export function dayOf(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

const sign = (body: string, secret: string) => createHmac('sha256', secret).update(`guest-pass:${body}`).digest('base64url');

/** Today's pass for this browser. A missing, changed or older cookie counts as no runs yet. */
export function readGuestPass(cookieHeader: string | null | undefined, secret: string, now: number): GuestPass {
  const today = dayOf(now);
  const fresh: GuestPass = { day: today, runs: 0 };
  if (!cookieHeader) return fresh;
  const raw = cookieHeader
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${GUEST_PASS_COOKIE}=`))
    ?.slice(GUEST_PASS_COOKIE.length + 1);
  if (!raw) return fresh;
  const [day, count, mac] = raw.split('.');
  if (!day || !count || !mac || day !== today || !/^\d{1,6}$/.test(count)) return fresh;
  const expected = Buffer.from(sign(`${day}.${count}`, secret));
  const given = Buffer.from(mac);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return fresh;
  return { day, runs: Number(count) };
}

/** The Set-Cookie value that stores a pass. It lasts two days, so it always outlives the day it counts. */
export function guestPassCookie(pass: GuestPass, secret: string, secure: boolean): string {
  const body = `${pass.day}.${pass.runs}`;
  return `${GUEST_PASS_COOKIE}=${body}.${sign(body, secret)}; Path=/; Max-Age=172800; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`;
}

/** Counts the live runs all guests started today. */
export interface GuestMeter {
  count(now: number): Promise<number>;
  add(now: number): Promise<void>;
}

/** A meter held in memory. It starts again at zero when the day changes or the server restarts. */
export function memoryGuestMeter(): GuestMeter {
  let day = '';
  let runs = 0;
  const roll = (now: number) => {
    const today = dayOf(now);
    if (today !== day) {
      day = today;
      runs = 0;
    }
  };
  return {
    async count(now) {
      roll(now);
      return runs;
    },
    async add(now) {
      roll(now);
      runs += 1;
    },
  };
}
