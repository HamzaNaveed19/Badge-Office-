import { createServerClient } from '@supabase/ssr';
import { NextResponse, type NextRequest } from 'next/server';
import { getConfig, hasDatabase } from '@/lib/config';
import { isGuestOnlyPath, isProtectedPath, safeNext, HOME_AFTER_SIGN_IN } from '@/lib/db/next-path';
import { sessionCookieOptions } from '@/lib/db/cookie-options';

/**
 * Runs before every page. It does two things:
 *
 * 1. Keeps the session cookie fresh. A page cannot write cookies while it
 *    renders, so an expiring session is renewed here.
 * 2. Sends signed-out visitors away from pages that need an account, and
 *    signed-in visitors away from the sign-in pages.
 *
 * This is a convenience, not the lock: every data and agent route checks the
 * session itself, and the database's row level security checks it again.
 */
export async function proxy(request: NextRequest): Promise<NextResponse> {
  const path = request.nextUrl.pathname;
  const config = getConfig();

  if (!hasDatabase(config)) {
    // No sign-in service: the sign-in page explains what is missing.
    if (isProtectedPath(path)) return NextResponse.redirect(new URL('/sign-in', request.url));
    return NextResponse.next({ request });
  }

  let response = NextResponse.next({ request });
  const options = sessionCookieOptions(config);
  const db = createServerClient(config.supabase.url!, config.supabase.publishableKey!, {
    cookieOptions: options,
    cookies: {
      getAll: () => request.cookies.getAll(),
      setAll(list, headers) {
        // The page that renders next must see the renewed session, and the browser must store it.
        for (const { name, value } of list) request.cookies.set(name, value);
        response = NextResponse.next({ request });
        for (const { name, value, options: o } of list) response.cookies.set(name, value, { ...o, ...options });
        for (const [key, value] of Object.entries(headers ?? {})) response.headers.set(key, value);
      },
    },
  });

  let signedIn = false;
  try {
    const { data, error } = await db.auth.getClaims();
    signedIn = !error && typeof data?.claims?.sub === 'string' && data.claims.role === 'authenticated';
  } catch {
    signedIn = false;
  }

  const redirectTo = (target: string): NextResponse => {
    const to = NextResponse.redirect(new URL(target, request.url));
    // Carry a renewed or cleared session over to the redirect.
    for (const cookie of response.cookies.getAll()) to.cookies.set(cookie);
    return to;
  };

  if (!signedIn && isProtectedPath(path)) {
    const next = safeNext(`${path}${request.nextUrl.search}`, HOME_AFTER_SIGN_IN);
    return redirectTo(`/sign-in?next=${encodeURIComponent(next)}`);
  }
  if (signedIn && isGuestOnlyPath(path)) return redirectTo(safeNext(request.nextUrl.searchParams.get('next')));
  return response;
}

export const config = {
  // Pages only. API routes check the session themselves; static files need no session.
  matcher: ['/((?!api/|_next/static|_next/image|favicon.ico|icon.svg|robots.txt|sitemap.xml|demo/|recordings/|.*\\.(?:png|jpg|jpeg|gif|svg|webp|ico|json|txt|css|js|map)$).*)'],
};
