import type { ReactNode } from 'react';
import { Notice } from '@/components/ui';

/** The frame around every sign-in page: a title, one line of help, the form, a footer link. */
export function AuthShell({ title, lead, children, footer, configured, notice }: { title: string; lead: ReactNode; children: ReactNode; footer?: ReactNode; configured: boolean; notice?: ReactNode }) {
  return (
    <div className="mx-auto max-w-md py-6">
      <h1 className="font-display text-3xl font-bold">{title}</h1>
      <p className="mt-2 text-sm text-muted">{lead}</p>
      <div className="card mt-5 grid gap-4 p-5">
        {!configured ? (
          <Notice tone="warn" role="alert">
            Sign-in is not set up on this deployment yet. It needs a database: set <code className="font-mono">SUPABASE_URL</code> and <code className="font-mono">SUPABASE_PUBLISHABLE_KEY</code> on the server, then reload this page.
          </Notice>
        ) : null}
        {notice ? <Notice tone="warn" role="status">{notice}</Notice> : null}
        {children}
      </div>
      {footer ? <p className="mt-4 text-sm">{footer}</p> : null}
    </div>
  );
}

export const LINK_EXPIRED = 'That link has expired or was already used. Ask for a new one below.';
