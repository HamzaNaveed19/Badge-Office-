'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { api, ApiFailure, type Me } from '@/lib/client/api';
import { Button, linkButton, Notice } from '../ui';
import { useLoad } from '../use-load';

function ProfileForm({ me, onSaved }: { me: Me; onSaved: () => void }) {
  const [fullName, setFullName] = useState(me.profile.fullName);
  const [jobTitle, setJobTitle] = useState(me.profile.jobTitle);
  const [status, setStatus] = useState<'idle' | 'saving' | 'saved' | string>('idle');

  const save = async () => {
    setStatus('saving');
    try {
      await api.updateProfile({ fullName: fullName.trim(), jobTitle: jobTitle.trim() });
      setStatus('saved');
      onSaved();
    } catch (err) {
      setStatus(err instanceof ApiFailure ? err.message : 'Your details could not be saved. Please try again.');
    }
  };

  return (
    <form className="card grid gap-3 p-4" onSubmit={(e) => { e.preventDefault(); void save(); }}>
      <h2 className="font-display text-xl font-bold">Your details</h2>
      <p className="text-sm text-muted">Signed in as <strong className="text-ink">{me.user.email}</strong>. Your name is shown in the menu and on your dashboard. When you sign a badge you type your name yourself each time: the app never fills in a signature.</p>
      <label className="text-sm"><span className="block text-xs font-semibold">Your name</span><input value={fullName} onChange={(e) => setFullName(e.target.value)} maxLength={80} className="mt-0.5 w-full max-w-sm rounded-md border border-line bg-card px-2.5 py-1.5" /></label>
      <label className="text-sm"><span className="block text-xs font-semibold">Your role</span><input value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} maxLength={80} placeholder="For example, Head of Operations" className="mt-0.5 w-full max-w-sm rounded-md border border-line bg-card px-2.5 py-1.5" /></label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={status === 'saving'}>{status === 'saving' ? 'Saving…' : 'Save'}</Button>
        {status === 'saved' ? <span className="text-sm text-cleared" role="status">Saved.</span> : null}
        {status !== 'idle' && status !== 'saving' && status !== 'saved' ? <span className="text-sm text-denied" role="alert">{status}</span> : null}
      </div>
    </form>
  );
}

function DangerZone({ email }: { email: string }) {
  const router = useRouter();
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  const close = async () => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api.deleteAccount();
      // The session is gone: go to the start page and have the server draw the signed-out header.
      router.replace('/');
      router.refresh();
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'The account could not be closed. Please try again.');
      setBusy(false);
    }
  };

  return (
    <section className="card grid gap-2 border-denied/40 p-4">
      <h2 className="font-display text-xl font-bold text-denied">Close this account</h2>
      <p className="text-sm text-muted">This deletes your workspaces, runs, badges and logs for good. Download anything you want to keep first. It cannot be undone.</p>
      <label className="text-sm"><span className="block text-xs font-semibold">Type your email address to confirm</span><input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="mt-0.5 w-full max-w-sm rounded-md border border-line bg-card px-2.5 py-1.5" /></label>
      {problem ? <Notice tone="error" role="alert">{problem}</Notice> : null}
      <div><Button variant="danger" disabled={busy || typed.trim().toLowerCase() !== email.toLowerCase()} onClick={() => void close()}>{busy ? 'Closing…' : 'Delete my account and everything in it'}</Button></div>
    </section>
  );
}

/** The account page: who you are here, how many runs you have left, and the way out. */
export function AccountScreen() {
  const load = useCallback((signal: AbortSignal) => api.me(signal), []);
  const { data: me, error, loading, reload } = useLoad(load);

  if (loading) return <p className="py-10 text-center text-muted">Loading your account…</p>;
  if (error) return <Notice tone="error" role="alert">{error}</Notice>;
  if (!me) return <Notice tone="warn">You are not signed in. <Link href="/sign-in?next=/account" className="font-semibold underline">Sign in</Link></Notice>;

  const left = Math.max(0, me.usage.limit - me.usage.runsToday);
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <h1 className="font-display text-4xl font-bold">Your account</h1>
      <ProfileForm me={me} onSaved={reload} />

      <section className="card grid gap-2 p-4">
        <h2 className="font-display text-xl font-bold">Runs</h2>
        <p className="text-sm"><strong>{left} of {me.usage.limit}</strong> runs left today. You have started {me.usage.runsToday} in the last 24 hours.</p>
        <p className="text-sm text-muted">Each run calls a real AI model about twenty-five times, which costs money and is rate-limited, so every account has a daily allowance. A run frees up 24 hours after it started.</p>
      </section>

      <section className="card grid gap-2 p-4">
        <h2 className="font-display text-xl font-bold">Your data</h2>
        <p className="text-sm text-muted">Workspaces, runs, badges and logs are stored in this app’s database under your account, and only you can read them. Job descriptions and the sample records an agent reads during a run are sent to the AI model provider to produce each step. Do not upload live personal data or secrets.</p>
        <p className="flex flex-wrap gap-2"><Link href="/workspaces" className={linkButton()}>Workspaces</Link><Link href="/run" className={linkButton()}>Runs</Link><Link href="/registry" className={linkButton()}>Badges</Link></p>
      </section>

      <DangerZone email={me.user.email} />
    </div>
  );
}
