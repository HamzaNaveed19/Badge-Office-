'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { signOutAction } from '@/lib/db/auth-actions';
import { cx } from '../ui';
import { StatusPill } from './status-pill';

export interface HeaderUser {
  email: string;
  fullName?: string;
}

/** For a visitor with no account: the short way to see it work comes first. */
const PUBLIC_NAV = [
  { href: '/try', label: 'Try it' },
  { href: '/how-it-works', label: 'How it works' },
  { href: '/integrate', label: 'Use a badge' },
  { href: '/guide', label: 'Guide' },
  { href: '/for-judges', label: 'For judges' },
];

const MEMBER_NAV = [
  { href: '/dashboard', label: 'Dashboard' },
  { href: '/workspaces', label: 'Workspaces' },
  { href: '/run', label: 'Runs' },
  { href: '/registry', label: 'Badges' },
  { href: '/try', label: 'Demo' },
  { href: '/guide', label: 'Guide' },
  { href: '/how-it-works', label: 'How it works' },
  { href: '/integrate', label: 'Use a badge' },
];

export function Header({ user }: { user: HeaderUser | null }) {
  const pathname = usePathname();
  const nav = user ? MEMBER_NAV : PUBLIC_NAV;
  return (
    <header className="no-print border-b border-line bg-card">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5">
        <Link href={user ? '/dashboard' : '/'} className="flex items-center gap-2 font-display text-lg font-bold text-ink">
          <span aria-hidden="true" className="grid h-7 w-7 place-items-center rounded-md bg-accent font-mono text-xs font-bold text-white">BO</span>
          Badge Office
        </Link>
        <nav aria-label="Main" className="order-3 flex w-full gap-1 overflow-x-auto text-sm sm:order-none sm:w-auto">
          {nav.map((item) => {
            const active = item.href === '/' ? pathname === '/' : pathname.startsWith(item.href);
            return (
              <Link key={item.href} href={item.href} aria-current={active ? 'page' : undefined} className={cx('whitespace-nowrap rounded-md px-2.5 py-1 font-medium', active ? 'bg-accent-soft text-accent-strong' : 'text-muted hover:bg-sunk hover:text-ink')}>
                {item.label}
              </Link>
            );
          })}
        </nav>
        <div className="ml-auto flex flex-wrap items-center gap-2 text-sm">
          <StatusPill />
          {user ? (
            <>
              <Link href="/account" className="max-w-[14rem] truncate rounded-md px-2 py-1 font-medium text-muted hover:bg-sunk hover:text-ink" title="Your account">
                {user.fullName || user.email}
              </Link>
              <form action={signOutAction}>
                <button type="submit" className="rounded-md border border-line px-2.5 py-1 font-semibold hover:bg-sunk">Sign out</button>
              </form>
            </>
          ) : (
            <Link href="/sign-in" className="rounded-md border border-line px-2.5 py-1 font-semibold hover:bg-sunk" title="An account is optional. It keeps your runs and lets you bring your own company.">Sign in</Link>
          )}
        </div>
      </div>
    </header>
  );
}

export function Footer({ repoUrl }: { repoUrl?: string }) {
  return (
    <footer className="no-print mt-10 border-t border-line">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-4 text-xs text-muted">
        <span>Badge Office rehearses an agent’s job in a sandbox, on made-up sample records: the demo company’s, or the ones you upload. It helps you decide what access to give; it does not itself enforce access on real systems.</span>
        <span className="flex flex-wrap gap-3">
          <Link href="/try" className="underline">Try it</Link>
          <Link href="/guide" className="underline">Guide</Link>
          <Link href="/how-it-works" className="underline">How it works</Link>
          <Link href="/integrate" className="underline">Use a badge</Link>
          <Link href="/for-judges" className="underline">For judges</Link>
          {repoUrl ? <a href={repoUrl} target="_blank" rel="noreferrer noopener" className="underline">Source code</a> : null}
        </span>
      </div>
    </footer>
  );
}
