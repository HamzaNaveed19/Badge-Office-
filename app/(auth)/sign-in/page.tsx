import type { Metadata } from 'next';
import Link from 'next/link';
import { SignInForm } from '@/components/auth/forms';
import { AuthShell } from '@/components/auth/shell';
import { safeNext } from '@/lib/db/next-path';
import { databaseConfigured } from '@/lib/db/server';

export const metadata: Metadata = { title: 'Sign in' };
export const dynamic = 'force-dynamic';

export default async function SignInPage({ searchParams }: { searchParams: Promise<{ next?: string; notice?: string }> }) {
  const params = await searchParams;
  const next = params.next ? safeNext(params.next) : undefined;
  const configured = databaseConfigured();
  return (
    <AuthShell
      title="Sign in"
      lead="Your workspaces, runs and signed badges are kept in your account. Only you can see them."
      configured={configured}
      notice={params.notice === 'link' ? 'That link has expired or was already used. Sign in, or ask for a new link.' : undefined}
      footer={<>New here? <Link href={next ? `/sign-up?next=${encodeURIComponent(next)}` : '/sign-up'} className="font-semibold text-accent underline">Create an account</Link>. It takes a minute.</>}
    >
      <SignInForm next={next} disabled={!configured} />
    </AuthShell>
  );
}
