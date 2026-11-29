import { z } from 'zod';
import type { Db } from './server';

/**
 * Sign-up, sign-in, password reset and sign-out. One function each; the form
 * actions and the JSON routes both call these. Messages are written for the
 * person at the screen and never repeat what the sign-in service said, so they
 * cannot reveal whether an email address has an account.
 */

export const MIN_PASSWORD = 8;
/** bcrypt, which stores the password, reads at most 72 bytes. */
export const MAX_PASSWORD = 72;

const Email = z.string().trim().toLowerCase().min(3).max(254).pipe(z.email());
const Password = z.string().min(MIN_PASSWORD).max(MAX_PASSWORD);
const Name = z.string().trim().min(1).max(120);

export type AuthResult =
  | { ok: true; /** True when the account must be confirmed by email before it can sign in. */ confirm?: boolean }
  | { ok: false; message: string; field?: 'name' | 'email' | 'password' };

const GENERIC = 'Something went wrong on our side. Please try again in a moment.';
const TOO_MANY = 'Too many attempts. Wait a few minutes and try again.';

type AuthError = { status?: number; code?: string; message?: string } | null;

const rateLimited = (error: AuthError) => error?.status === 429 || /rate limit/i.test(error?.message ?? '');

function checkEmail(raw: unknown): { ok: true; email: string } | { ok: false; message: string; field: 'email' } {
  const email = Email.safeParse(raw);
  return email.success ? { ok: true, email: email.data } : { ok: false, message: 'Enter a valid email address.', field: 'email' };
}

function checkPassword(raw: unknown): { ok: true; password: string } | { ok: false; message: string; field: 'password' } {
  if (typeof raw === 'string' && Buffer.byteLength(raw, 'utf8') > MAX_PASSWORD) return { ok: false, message: `Use a password of at most ${MAX_PASSWORD} characters.`, field: 'password' };
  const password = Password.safeParse(raw);
  return password.success ? { ok: true, password: password.data } : { ok: false, message: `Use a password of at least ${MIN_PASSWORD} characters.`, field: 'password' };
}

export async function signIn(db: Db, input: { email: unknown; password: unknown }): Promise<AuthResult> {
  const email = checkEmail(input.email);
  if (!email.ok) return email;
  if (typeof input.password !== 'string' || !input.password) return { ok: false, message: 'Enter your password.', field: 'password' };
  const { error } = await db.auth.signInWithPassword({ email: email.email, password: input.password });
  if (!error) return { ok: true };
  if (rateLimited(error)) return { ok: false, message: TOO_MANY };
  if (error.code === 'email_not_confirmed') return { ok: false, message: 'Confirm your email address first: open the link in the email we sent when you signed up.' };
  if (error.status && error.status >= 500) return { ok: false, message: GENERIC };
  return { ok: false, message: 'That email and password do not match.' };
}

export async function signUp(db: Db, input: { name: unknown; email: unknown; password: unknown }): Promise<AuthResult> {
  const name = Name.safeParse(input.name);
  if (!name.success) return { ok: false, message: 'Enter your name.', field: 'name' };
  const email = checkEmail(input.email);
  if (!email.ok) return email;
  const password = checkPassword(input.password);
  if (!password.ok) return password;
  const { data, error } = await db.auth.signUp({ email: email.email, password: password.password, options: { data: { full_name: name.data } } });
  if (error) {
    if (rateLimited(error)) return { ok: false, message: TOO_MANY };
    if (error.code === 'weak_password') return { ok: false, message: 'That password is too easy to guess. Use a longer one.', field: 'password' };
    if (error.status && error.status >= 500) return { ok: false, message: GENERIC };
    // Most often the address already has an account. Say so without confirming it.
    return { ok: false, message: 'We could not create an account with that email address. If you already have one, sign in instead.' };
  }
  // With email confirmation switched on there is no session yet.
  return { ok: true, confirm: !data.session };
}

/** Always answers the same way, whether or not the address has an account. */
export async function requestPasswordReset(db: Db, input: { email: unknown }): Promise<AuthResult> {
  const email = checkEmail(input.email);
  if (!email.ok) return email;
  const { error } = await db.auth.resetPasswordForEmail(email.email);
  if (error && rateLimited(error)) return { ok: false, message: TOO_MANY };
  if (error?.status && error.status >= 500) return { ok: false, message: GENERIC };
  return { ok: true };
}

/** Needs a session: the one made by the reset link, or a normal sign-in. */
export async function changePassword(db: Db, input: { password: unknown }): Promise<AuthResult> {
  const password = checkPassword(input.password);
  if (!password.ok) return password;
  const { error } = await db.auth.updateUser({ password: password.password });
  if (!error) return { ok: true };
  if (rateLimited(error)) return { ok: false, message: TOO_MANY };
  if (error.code === 'same_password') return { ok: false, message: 'Choose a password you have not used on this account.', field: 'password' };
  if (error.code === 'weak_password') return { ok: false, message: 'That password is too easy to guess. Use a longer one.', field: 'password' };
  if (error.status === 401 || error.status === 403 || error.code === 'session_not_found') return { ok: false, message: 'This reset link has expired. Ask for a new one.' };
  return { ok: false, message: GENERIC };
}

/** Ends this browser's session only; other devices stay signed in. */
export async function signOut(db: Db): Promise<void> {
  await db.auth.signOut({ scope: 'local' }).catch(() => undefined);
}

export const EMAIL_LINK_TYPES = ['email', 'signup', 'recovery', 'invite', 'magiclink', 'email_change'] as const;
export type EmailLinkType = (typeof EMAIL_LINK_TYPES)[number];

/** Check the one-time token from an email link. On success the response carries the session cookie. */
export async function confirmEmailLink(db: Db, tokenHash: string, type: EmailLinkType): Promise<boolean> {
  const { error } = await db.auth.verifyOtp({ token_hash: tokenHash, type });
  return !error;
}
