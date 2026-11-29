'use client'; // Error boundaries must be Client Components

import Link from 'next/link';
import { useEffect } from 'react';
import { Button, linkButton } from '@/components/ui';

/** Shown when a page fails unexpectedly. It never shows the error itself, which could carry internal details. */
export default function PageError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error('[page error]', error instanceof Error ? error.message : 'unknown error');
  }, [error]);

  return (
    <div className="mx-auto max-w-xl space-y-4 py-12 text-center">
      <h1 className="font-display text-3xl font-bold">Something went wrong on this page</h1>
      <p className="text-muted">Nothing you saved is lost. Runs, workspaces and badges are stored in your account as you go.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Button variant="primary" size="lg" onClick={() => retry()}>Try again</Button>
        <Link href="/dashboard" className={linkButton(false, true)}>Go to your dashboard</Link>
      </div>
    </div>
  );
}
