'use client';

import Link from 'next/link';
import { useActionState, useId, useState, type ReactNode } from 'react';
import { Button, Notice } from '@/components/ui';
import { forgotPasswordAction, resetPasswordAction, signInAction, signUpAction, type AuthFormState } from '@/lib/db/auth-actions';

/**
 * The four sign-in forms. Each posts to a server action; the browser never
 * talks to the sign-in service itself. They work without JavaScript too.
 */

const INPUT = 'mt-1 w-full rounded-lg border border-line bg-card px-3 py-2 text-base text-ink placeholder:text-muted/70 aria-[invalid=true]:border-denied';
const MIN_PASSWORD = 8;

function Field({ label, hint, error, children, id }: { label: string; hint?: string; error?: string; children: (props: { id: string; 'aria-describedby'?: string; 'aria-invalid'?: boolean }) => ReactNode; id: string }) {
  const describedBy = [hint ? `${id}-hint` : '', error ? `${id}-error` : ''].filter(Boolean).join(' ') || undefined;
  return (
    <div>
      <label htmlFor={id} className="text-sm font-semibold">{label}</label>
      {children({ id, 'aria-describedby': describedBy, ...(error ? { 'aria-invalid': true } : {}) })}
      {hint ? <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{hint}</p> : null}
      {error ? <p id={`${id}-error`} className="mt-1 text-sm font-semibold text-denied">{error}</p> : null}
    </div>
  );
}

function PasswordField({ id, name = 'password', label, hint, error, autoComplete }: { id: string; name?: string; label: string; hint?: string; error?: string; autoComplete: 'current-password' | 'new-password' }) {
  const [shown, setShown] = useState(false);
  return (
    <Field id={id} label={label} hint={hint} error={error}>
      {(props) => (
        <div className="relative">
          <input {...props} name={name} type={shown ? 'text' : 'password'} required minLength={autoComplete === 'new-password' ? MIN_PASSWORD : undefined} maxLength={72} autoComplete={autoComplete} className={`${INPUT} pr-16`} />
          <button type="button" onClick={() => setShown((v) => !v)} aria-pressed={shown} className="absolute right-2 top-1/2 mt-0.5 -translate-y-1/2 rounded px-2 py-1 text-xs font-semibold text-accent hover:bg-accent-soft">
            {shown ? 'Hide' : 'Show'}
            <span className="sr-only"> password</span>
          </button>
        </div>
      )}
    </Field>
  );
}

function Messages({ state }: { state: AuthFormState | undefined }) {
  return (
    <>
      {state?.notice ? <Notice tone="ok" role="status">{state.notice}</Notice> : null}
      {state?.error && !state.field ? <Notice tone="error" role="alert">{state.error}</Notice> : null}
    </>
  );
}

const fieldError = (state: AuthFormState | undefined, field: NonNullable<AuthFormState['field']>) => (state?.field === field ? state.error : undefined);

export function SignInForm({ next, disabled }: { next?: string; disabled?: boolean }) {
  const [state, action, pending] = useActionState(signInAction, undefined);
  const id = useId();
  return (
    <form action={action} className="grid gap-4">
      <Messages state={state} />
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field id={`${id}-email`} label="Email address" error={fieldError(state, 'email')}>
        {(props) => <input {...props} name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={state?.values?.email} className={INPUT} />}
      </Field>
      <PasswordField id={`${id}-password`} label="Password" autoComplete="current-password" error={fieldError(state, 'password')} />
      <Button type="submit" variant="primary" size="lg" disabled={pending || disabled}>{pending ? 'Signing in…' : 'Sign in'}</Button>
      <p className="text-sm">
        <Link href="/forgot-password" className="font-semibold text-accent underline">Forgot your password?</Link>
      </p>
    </form>
  );
}

export function SignUpForm({ next, disabled }: { next?: string; disabled?: boolean }) {
  const [state, action, pending] = useActionState(signUpAction, undefined);
  const id = useId();
  if (state?.notice) {
    return (
      <div className="grid gap-4">
        <Notice tone="ok" role="status">{state.notice}</Notice>
        <p className="text-sm">
          <Link href={next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in'} className="font-semibold text-accent underline">Go to sign in</Link>
        </p>
      </div>
    );
  }
  return (
    <form action={action} className="grid gap-4">
      <Messages state={state} />
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <Field id={`${id}-name`} label="Your name" hint="Shown on badges you sign. You can change it later." error={fieldError(state, 'name')}>
        {(props) => <input {...props} name="name" type="text" required maxLength={120} autoComplete="name" defaultValue={state?.values?.name} className={INPUT} />}
      </Field>
      <Field id={`${id}-email`} label="Email address" error={fieldError(state, 'email')}>
        {(props) => <input {...props} name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={state?.values?.email} className={INPUT} />}
      </Field>
      <PasswordField id={`${id}-password`} label="Password" hint={`At least ${MIN_PASSWORD} characters. A short sentence is easier to remember than a jumble.`} autoComplete="new-password" error={fieldError(state, 'password')} />
      <Button type="submit" variant="primary" size="lg" disabled={pending || disabled}>{pending ? 'Creating your account…' : 'Create account'}</Button>
    </form>
  );
}

export function ForgotPasswordForm({ disabled }: { disabled?: boolean }) {
  const [state, action, pending] = useActionState(forgotPasswordAction, undefined);
  const id = useId();
  return (
    <form action={action} className="grid gap-4">
      <Messages state={state} />
      <Field id={`${id}-email`} label="Email address" hint="We send a link that lets you choose a new password." error={fieldError(state, 'email')}>
        {(props) => <input {...props} name="email" type="email" required maxLength={254} autoComplete="email" defaultValue={state?.values?.email} className={INPUT} />}
      </Field>
      <Button type="submit" variant="primary" size="lg" disabled={pending || disabled}>{pending ? 'Sending…' : 'Send the link'}</Button>
    </form>
  );
}

export function ResetPasswordForm({ disabled }: { disabled?: boolean }) {
  const [state, action, pending] = useActionState(resetPasswordAction, undefined);
  const id = useId();
  return (
    <form action={action} className="grid gap-4">
      <Messages state={state} />
      <PasswordField id={`${id}-password`} label="New password" hint={`At least ${MIN_PASSWORD} characters.`} autoComplete="new-password" error={fieldError(state, 'password')} />
      <PasswordField id={`${id}-confirm`} name="confirm" label="New password, once more" autoComplete="new-password" />
      <Button type="submit" variant="primary" size="lg" disabled={pending || disabled}>{pending ? 'Saving…' : 'Save new password'}</Button>
    </form>
  );
}
