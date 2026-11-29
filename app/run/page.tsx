import type { Metadata } from 'next';
import { Suspense } from 'react';
import { RunScreen } from '@/components/run/run-screen';

export const metadata: Metadata = { title: 'Run' };

export default function RunPage() {
  return (
    <Suspense fallback={<p className="py-10 text-center text-muted">Loading the run…</p>}>
      <RunScreen />
    </Suspense>
  );
}
