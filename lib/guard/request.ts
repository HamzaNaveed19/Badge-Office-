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

/** Below Vercel's 4.5 MB request limit, and room for a 1.5 MB company file plus the step's own input. */
export const MAX_REQUEST_BYTES = 4_000_000;

/** Refuse an oversized body from its declared length, before reading it. */
export function tooLarge(request: Request): boolean {
  const length = Number(request.headers.get('content-length') ?? 0);
  return Number.isFinite(length) && length > MAX_REQUEST_BYTES;
}

export function clientAddress(request: { headers: Headers }): string {
  return request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'local';
}
