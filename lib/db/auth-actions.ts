'use server';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { changePassword, requestPasswordReset, signIn, signOut, signUp } from './auth';
import { clientAddress } from './http';
import { HOME_AFTER_SIGN_IN, safeNext } from './next-path';
import { createDb } from './server';
import { authThrottle } from './throttle';

/**
 * Form actions for the sign-in pages and the header's sign-out button. They
 * run on the server only; the browser posts a form and gets a redirect or a
 * message back. Next.js refuses these calls from another site (Origin check).
 */

export interface AuthFormState {
  error?: string;
  /** Which field the error is about, so the form can point at it. */
  field?: 'name' | 'email' | 'password';
  /** A neutral confirmation, for example after asking for a reset link. */
  notice?: string;
  /** What the person typed, so the form does not empty itself. Never the password. */
  values?: { name?: string; email?: string };
}

const NO_DATABASE = 'Sign-in is not set up on this deployment yet. It needs SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY.';
const TOO_MANY = 'Too many attempts. Wait a few minutes and try again.';

const field = (form: FormData, name: string): string => {
  const v = form.get(name);
  return typeof v === 'string' ? v : '';
};

async function allowed(): Promise<boolean> {
  return authThrottle().take(clientAddress({ headers: await headers() }));
}

export async function signInAction(_prev: AuthFormState | undefined, form: FormData): Promise<AuthFormState> {
  const values = { email: field(form, 'email').trim() };
  if (!(await allowed())) return { error: TOO_MANY, values };
  const db = await createDb();
  if (!db) return { error: NO_DATABASE, values };
  const result = await signIn(db, { email: values.email, password: field(form, 'password') });
  if (!result.ok) return { error: result.message, field: result.field, values };
  redirect(safeNext(field(form, 'next')));
}

export async function signUpAction(_prev: AuthFormState | undefined, form: FormData): Promise<AuthFormState> {
  const values = { name: field(form, 'name').trim(), email: field(form, 'email').trim() };
  if (!(await allowed())) return { error: TOO_MANY, values };
  const db = await createDb();
  if (!db) return { error: NO_DATABASE, values };
  const result = await signUp(db, { name: values.name, email: values.email, password: field(form, 'password') });
  if (!result.ok) return { error: result.message, field: result.field, values };
  if (result.confirm) return { notice: `Almost there. We sent a link to ${values.email}. Open it to confirm your address, then sign in.` };
  redirect(safeNext(field(form, 'next')));
}

export async function forgotPasswordAction(_prev: AuthFormState | undefined, form: FormData): Promise<AuthFormState> {
  const values = { email: field(form, 'email').trim() };
  if (!(await allowed())) return { error: TOO_MANY, values };
  const db = await createDb();
  if (!db) return { error: NO_DATABASE, values };
  const result = await requestPasswordReset(db, { email: values.email });
  if (!result.ok) return { error: result.message, field: result.field, values };
  return { notice: 'If that address has an account, a link to choose a new password is on its way. It works for one hour.' };
}

export async function resetPasswordAction(_prev: AuthFormState | undefined, form: FormData): Promise<AuthFormState> {
  if (!(await allowed())) return { error: TOO_MANY };
  const db = await createDb();
  if (!db) return { error: NO_DATABASE };
  const password = field(form, 'password');
  if (password !== field(form, 'confirm')) return { error: 'The two passwords are not the same.', field: 'password' };
  const result = await changePassword(db, { password });
  if (!result.ok) return { error: result.message, field: result.field };
  redirect(HOME_AFTER_SIGN_IN);
}

/** For `<form action={signOutAction}>` in the header. */
export async function signOutAction(): Promise<void> {
  const db = await createDb();
  if (db) await signOut(db);
  redirect('/');
}
