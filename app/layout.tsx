import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { Footer, Header } from '@/components/site/header';
import { HealthProvider } from '@/components/site/status-pill';
import { getSessionUser } from '@/lib/db/server';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Badge Office', template: '%s' },
  description: 'Badge Office onboards an AI agent the way a company onboards a new hire: a job description, the least access the job needs, a rehearsal against an attacker, and a named person who signs.',
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#f4f1e9' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const user = await getSessionUser();
  return (
    <html lang="en">
      <body>
        <a href="#main" className="sr-only-focusable absolute left-2 top-2 z-50 rounded bg-accent px-3 py-1.5 text-sm font-semibold text-white">
          Skip to content
        </a>
        <HealthProvider>
          <Header user={user ? { email: user.email, fullName: user.fullName } : null} />
          <main id="main" className="print-root mx-auto max-w-7xl px-4 py-5">
            {children}
          </main>
          <Footer />
        </HealthProvider>
      </body>
    </html>
  );
}
