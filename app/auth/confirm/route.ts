import { NextResponse, type NextRequest } from 'next/server';
import { EMAIL_LINK_TYPES, confirmEmailLink, type EmailLinkType } from '@/lib/db/auth';
import { HOME_AFTER_SIGN_IN, safeNext } from '@/lib/db/next-path';
import { createDb } from '@/lib/db/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * GET /auth/confirm?token_hash=…&type=…&next=…
 *
 * Where the links in the sign-up and password-reset emails land. The one-time
 * token is checked on the server; on success the visitor is signed in and sent
 * on, otherwise back to the sign-in page with a plain explanation.
 */
export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  const tokenHash = params.get('token_hash') ?? '';
  const type = params.get('type') ?? '';
  const isRecovery = type === 'recovery';
  const next = safeNext(params.get('next'), isRecovery ? '/reset-password' : HOME_AFTER_SIGN_IN);
  const to = (path: string) => {
    const response = NextResponse.redirect(new URL(path, request.url));
    response.headers.set('Cache-Control', 'no-store');
    return response;
  };

  if (!tokenHash || tokenHash.length > 300 || !(EMAIL_LINK_TYPES as readonly string[]).includes(type)) return to('/sign-in?notice=link');
  const db = await createDb();
  if (!db) return to('/sign-in');
  const confirmed = await confirmEmailLink(db, tokenHash, type as EmailLinkType).catch(() => false);
  if (!confirmed) return to(isRecovery ? '/forgot-password?notice=link' : '/sign-in?notice=link');
  return to(isRecovery ? '/reset-password' : next);
}
