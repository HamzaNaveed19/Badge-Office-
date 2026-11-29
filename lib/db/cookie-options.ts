import type { CookieOptions } from '@supabase/ssr';
import type { AppConfig } from '../config';

/**
 * Options for the session cookie. It is HttpOnly because no script in the
 * browser ever needs the token: all calls go through this app's own routes.
 * Secure is set whenever the app is served over HTTPS.
 */
export function sessionCookieOptions(config: AppConfig): CookieOptions {
  return { path: '/', httpOnly: true, sameSite: 'lax', secure: config.appUrl.startsWith('https://') };
}
