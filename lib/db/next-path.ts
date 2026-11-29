/**
 * Where to send someone after signing in. Only a path inside this app is
 * accepted, so a link cannot use the sign-in page to bounce a visitor to
 * another site.
 */

export const HOME_AFTER_SIGN_IN = '/dashboard';

/** Pages that need a signed-in user. */
export const PROTECTED_PREFIXES = ['/dashboard', '/workspaces', '/run', '/runs', '/registry', '/account'] as const;

/** Pages a signed-in user has no use for. */
export const GUEST_ONLY = ['/sign-in', '/sign-up'] as const;

export function safeNext(value: unknown, fallback: string = HOME_AFTER_SIGN_IN): string {
  if (typeof value !== 'string' || value.length > 512) return fallback;
  // One leading slash, then anything except a second slash or a backslash, and no control characters.
  if (!/^\/(?![/\\])[^\u0000-\u001f\\]*$/.test(value)) return fallback;
  return value;
}

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

export function isProtectedPath(path: string): boolean {
  return PROTECTED_PREFIXES.some((p) => under(path, p));
}

export function isGuestOnlyPath(path: string): boolean {
  return GUEST_ONLY.some((p) => under(path, p));
}
