'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cx } from '../ui';
import { StatusPill } from './status-pill';

/** The short way to see it work comes first. */
const NAV = [
  { href: '/try', label: 'Try it' },
  { href: '/how-it-works', label: 'How it works' },
  { href: '/integrate', label: 'Use a badge' },
  { href: '/guide', label: 'Guide' },
  { href: '/for-judges', label: 'For judges' },
];

export function Header() {
  const pathname = usePathname();
  return (
    <header className="no-print border-b border-line bg-card">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-2.5">
        <Link href="/" className="flex items-center gap-2 font-display text-lg font-bold text-ink">
          <span aria-hidden="true" className="grid h-7 w-7 place-items-center rounded-md bg-accent font-mono text-xs font-bold text-white">BO</span>
          Badge Office
        </Link>
        <nav aria-label="Main" className="order-3 flex w-full gap-1 overflow-x-auto text-sm sm:order-none sm:w-auto">
          {NAV.map((item) => {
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
        </div>
      </div>
    </header>
  );
}

export function Footer({ repoUrl }: { repoUrl?: string }) {
  return (
    <footer className="no-print mt-10 border-t border-line">
      <div className="mx-auto flex max-w-7xl flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-4 text-xs text-muted">
        <span>Badge Office rehearses an agent’s job in a sandbox, on made-up sample records: the demo company’s, or a file of your own. It helps you decide what access to give; it does not itself enforce access on real systems.</span>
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
