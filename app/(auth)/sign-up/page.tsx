import type { Metadata } from 'next';
import Link from 'next/link';
import { SignUpForm } from '@/components/auth/forms';
import { AuthShell } from '@/components/auth/shell';
import { safeNext } from '@/lib/db/next-path';
import { databaseConfigured } from '@/lib/db/server';

export const metadata: Metadata = { title: 'Create an account' };
export const dynamic = 'force-dynamic';

export default async function SignUpPage({ searchParams }: { searchParams: Promise<{ next?: string }> }) {
  const params = await searchParams;
  const next = params.next ? safeNext(params.next) : undefined;
  const configured = databaseConfigured();
  return (
    <AuthShell
      title="Create an account"
      lead="An account keeps your workspaces, your runs and the badges you sign, so you can come back to them. Nothing is shared with other users."
      configured={configured}
      footer={<>Already have an account? <Link href={next ? `/sign-in?next=${encodeURIComponent(next)}` : '/sign-in'} className="font-semibold text-accent underline">Sign in</Link>.</>}
    >
      <SignUpForm next={next} disabled={!configured} />
    </AuthShell>
  );
}
