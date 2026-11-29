import type { Metadata } from 'next';
import { Suspense } from 'react';
import { TryScreen } from '@/components/try/try-screen';

export const metadata: Metadata = { title: 'Try it', description: 'Run Badge Office on the demo company. No account needed.' };

/** Public: the demo company for a visitor with no account. */
export default function TryPage() {
  return (
    <Suspense fallback={<p className="py-10 text-center text-muted">Loading…</p>}>
      <TryScreen />
    </Suspense>
  );
}
