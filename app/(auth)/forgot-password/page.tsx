import type { Metadata } from 'next';
import Link from 'next/link';
import { ForgotPasswordForm } from '@/components/auth/forms';
import { AuthShell, LINK_EXPIRED } from '@/components/auth/shell';
import { databaseConfigured } from '@/lib/db/server';

export const metadata: Metadata = { title: 'Forgot your password' };
export const dynamic = 'force-dynamic';

export default async function ForgotPasswordPage({ searchParams }: { searchParams: Promise<{ notice?: string }> }) {
  const params = await searchParams;
  const configured = databaseConfigured();
  return (
    <AuthShell
      title="Forgot your password?"
      lead="Enter the email address of your account. If it has one, we send a link to choose a new password."
      configured={configured}
      notice={params.notice === 'link' ? LINK_EXPIRED : undefined}
      footer={<>Remembered it? <Link href="/sign-in" className="font-semibold text-accent underline">Back to sign in</Link>.</>}
    >
      <ForgotPasswordForm disabled={!configured} />
    </AuthShell>
  );
}
