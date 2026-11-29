import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ResetPasswordForm } from '@/components/auth/forms';
import { AuthShell } from '@/components/auth/shell';
import { databaseConfigured, getSessionUser } from '@/lib/db/server';

export const metadata: Metadata = { title: 'Choose a new password' };
export const dynamic = 'force-dynamic';

/** Reached from the link in a reset email, which signs the visitor in first. Without that session there is nothing to reset. */
export default async function ResetPasswordPage() {
  const configured = databaseConfigured();
  const user = configured ? await getSessionUser() : null;
  if (configured && !user) redirect('/forgot-password?notice=link');
  return (
    <AuthShell
      title="Choose a new password"
      lead={user ? <>For the account <strong>{user.email}</strong>.</> : 'For your account.'}
      configured={configured}
      footer={<Link href="/dashboard" className="font-semibold text-accent underline">Keep my current password</Link>}
    >
      <ResetPasswordForm disabled={!configured} />
    </AuthShell>
  );
}
