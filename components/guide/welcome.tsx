'use client';

import Link from 'next/link';
import { useEffect, useRef } from 'react';
import { Button, linkButton } from '../ui';
import { useHydrated, useStoredChoice } from '../use-hydrated';
import { GUIDE_KEY, GUIDE_STATES } from './guide';

/**
 * Asked once, the first time someone opens the app in this browser: take the
 * guide, or skip it. Either answer is remembered, so it never asks twice. The
 * guide stays one click away in the top menu.
 */
export function Welcome({ signedIn }: { signedIn: boolean }) {
  const hydrated = useHydrated();
  const [seen, setSeen] = useStoredChoice(GUIDE_KEY, 'new', GUIDE_STATES);
  const dialog = useRef<HTMLDialogElement>(null);
  const show = hydrated && seen === 'new';

  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (show && !d.open) d.showModal();
    if (!show && d.open) d.close();
  }, [show]);

  return (
    <dialog ref={dialog} onClose={() => setSeen('seen')} aria-labelledby="welcome-title" className="m-auto w-[min(34rem,calc(100vw-2rem))] rounded-2xl border border-line bg-card p-6 text-ink shadow-xl backdrop:bg-ink/50">
      <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Welcome</p>
      <h2 id="welcome-title" className="font-display mt-1 text-3xl font-bold leading-tight">New to Badge Office?</h2>
      <p className="mt-3 text-[15px] leading-relaxed">
        This app helps you decide what an AI agent should be allowed to do in your company, test that decision before the agent goes live, and get a named person to sign for it.
      </p>
      <p className="mt-2 text-[15px] leading-relaxed">
        The guide explains the idea with real cases, the numbers behind it, and one worked example from start to finish. It takes about ten minutes, needs no technical knowledge, and you can leave it at any point.
      </p>
      <div className="mt-5 flex flex-wrap gap-2">
        <Link href="/guide" onClick={() => setSeen('seen')} className={linkButton(true, true)}>Take the guide →</Link>
        <Button size="lg" onClick={() => setSeen('seen')}>Skip for now</Button>
      </div>
      <p className="mt-3 text-xs text-muted">
        You can open the guide at any time from the menu at the top. {signedIn ? 'Your dashboard also lists the first steps.' : 'After you create an account, your dashboard lists the first steps.'}
      </p>
    </dialog>
  );
}
