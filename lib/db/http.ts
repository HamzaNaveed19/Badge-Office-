import { createDb, userOf, type Db, type SessionUser } from './server';
import type { DataError, DataErrorCode } from './types';

/** Shared plumbing of the data routes: one JSON shape, one sign-in check, one size check. */

const STATUS: Record<DataErrorCode, number> = {
  SIGNED_OUT: 401, NOT_FOUND: 404, BAD_REQUEST: 400, TOO_LARGE: 413, LIMIT_REACHED: 409, CONFLICT: 409,
  FORBIDDEN: 403, RATE_LIMITED: 429, NO_DATABASE: 503, SERVER_ERROR: 500,
};

const MESSAGE: Record<DataErrorCode, string> = {
  SIGNED_OUT: 'Please sign in to continue.',
  NOT_FOUND: 'That item does not exist, or it is not yours.',
  BAD_REQUEST: 'The request could not be read.',
  TOO_LARGE: 'That is too large to store.',
  LIMIT_REACHED: 'You have reached the limit.',
  CONFLICT: 'That conflicts with something already stored.',
  FORBIDDEN: 'This request was not allowed.',
  RATE_LIMITED: 'Too many attempts. Wait a few minutes and try again.',
  NO_DATABASE: 'This deployment has no database configured, so nothing can be saved. Set SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.',
  SERVER_ERROR: 'Something went wrong on the server. Nothing was changed.',
};

const NO_STORE = { 'Cache-Control': 'no-store' };

export function ok<T extends object>(body: T, status = 200): Response {
  return Response.json({ ok: true, ...body }, { status, headers: NO_STORE });
}

export function fail(code: DataErrorCode, message?: string, extra: { errors?: string[]; retryable?: boolean } = {}): Response {
  const body: DataError = { ok: false, error: { code, message: message ?? MESSAGE[code], retryable: extra.retryable ?? (code === 'SERVER_ERROR' || code === 'RATE_LIMITED') }, ...(extra.errors ? { errors: extra.errors } : {}) };
  return Response.json(body, { status: STATUS[code], headers: NO_STORE });
}

/** The 401 every data and agent route answers with when nobody is signed in. */
export const SIGNED_OUT_ERROR = { code: 'SIGNED_OUT' as const, message: MESSAGE.SIGNED_OUT, retryable: false };

/**
 * A request that changes something must come from this app's own pages.
 * Browsers send Origin on every cross-site POST, PUT, PATCH and DELETE, so a
 * foreign Origin is refused. Requests with no Origin (scripts, curl) carry no
 * ambient browser session risk and are let through.
 */
export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get('origin');
  if (!origin) return true;
  if (origin === 'null') return false;
  const host = request.headers.get('x-forwarded-host') ?? request.headers.get('host');
  try {
    return !!host && new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function clientAddress(request: { headers: Headers }): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'local';
}

export type Body = { ok: true; value: unknown } | { ok: false; response: Response };

/** Read a JSON body with a size limit, without trusting Content-Length alone. */
export async function readJson(request: Request, maxBytes: number): Promise<Body> {
  const declared = Number(request.headers.get('content-length') ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, response: fail('TOO_LARGE') };
  let text: string;
  try {
    text = await request.text();
  } catch {
    return { ok: false, response: fail('BAD_REQUEST') };
  }
  if (Buffer.byteLength(text, 'utf8') > maxBytes) return { ok: false, response: fail('TOO_LARGE') };
  try {
    return { ok: true, value: JSON.parse(text) as unknown };
  } catch {
    return { ok: false, response: fail('BAD_REQUEST', 'The request body is not valid JSON.') };
  }
}

export interface Signed {
  db: Db;
  user: SessionUser;
}

/**
 * Run a handler for the signed-in user. Answers 503 with no database, 401 when
 * signed out, 403 for a cross-site write, and never lets an internal error
 * reach the response.
 */
export async function withUser(request: Request, handler: (ctx: Signed) => Promise<Response>): Promise<Response> {
  try {
    if (request.method !== 'GET' && request.method !== 'HEAD' && !sameOrigin(request)) return fail('FORBIDDEN');
    const db = await createDb();
    if (!db) return fail('NO_DATABASE');
    const user = await userOf(db);
    if (!user) return fail('SIGNED_OUT');
    return await handler({ db, user });
  } catch (err) {
    console.error(`[data ${request.method} ${safePath(request)}] unexpected error:`, (err as Error)?.message);
    return fail('SERVER_ERROR');
  }
}

function safePath(request: Request): string {
  try {
    return new URL(request.url).pathname;
  } catch {
    return '';
  }
}
