import type { Metadata } from 'next';
import Link from 'next/link';
import { linkButton } from '@/components/ui';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <div className="mx-auto max-w-xl space-y-4 py-12 text-center">
      <h1 className="font-display text-3xl font-bold">There is no page at this address</h1>
      <p className="text-muted">The link may be old, or the workspace or run it pointed at may have been deleted.</p>
      <div className="flex flex-wrap justify-center gap-2">
        <Link href="/" className={linkButton(true, true)}>Go to the start page</Link>
        <Link href="/guide" className={linkButton(false, true)}>Read the guide</Link>
      </div>
    </div>
  );
}
