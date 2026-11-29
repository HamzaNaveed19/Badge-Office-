'use client';

import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';
import { demoSummary, loadDemoWorkspace, type WorkspaceSummary } from '@/lib/client/demo';
import { hasGuestRun } from '@/lib/client/storage';
import { RunScreen } from '../run/run-screen';
import { linkButton, Notice } from '../ui';
import { useHydrated } from '../use-hydrated';
import { JobStarter, statsLine } from '../workspace/workspace-ui';
import { OwnCompany } from './own-company';

/**
 * The way in: the demo company or your own, with no sign-in. The address decides
 * what shows: the run page for a run in progress or a kept one, otherwise the
 * list of jobs to pick from. The address never starts a run by itself; only a
 * click on this site does (see PendingJob in lib/client/storage).
 */
export function TryScreen() {
  const params = useSearchParams();
  // run: a job was queued by a click. last: the run this browser kept. watch: a recording, which costs nothing to play.
  const running = params.has('run') || params.has('last') || params.has('watch');
  return running ? <RunScreen /> : <TryLobby />;
}

function TryLobby() {
  const hydrated = useHydrated();
  const [workspace, setWorkspace] = useState<WorkspaceSummary | undefined>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    loadDemoWorkspace()
      .then((ws) => {
        if (alive) setWorkspace(demoSummary(ws));
      })
      .catch(() => {
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, []);

  const kept = hydrated && hasGuestRun();

  return (
    <div className="mx-auto max-w-5xl space-y-5 py-4">
      <header>
        <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">No account needed</p>
        <h1 className="font-display mt-1 text-4xl font-bold leading-tight">Try it on the demo company</h1>
        <p className="mt-2 max-w-3xl text-lg text-muted">
          Pick one of the AI agents below. Eight agents then work out the least access its job needs, test that against an attacker, and stop for your signature. A live run takes two to four minutes and asks you for two things: one decision and your name.
        </p>
        {workspace ? (
          <p className="mt-2 text-sm text-muted">
            The company is {workspace.companyName}, a made-up online stationery shop: {statsLine(workspace.stats)}. Every person and record in it is invented.
          </p>
        ) : null}
        {kept ? (
          <p className="mt-3">
            <Link href="/try?last=1" className={linkButton()}>Open your last run</Link>
          </p>
        ) : null}
      </header>

      {failed ? (
        <Notice tone="error" role="alert">
          The demo company could not be loaded. Check your connection and reload the page.
        </Notice>
      ) : workspace ? (
        <JobStarter workspace={workspace} />
      ) : (
        <p className="py-6 text-center text-muted">Loading the demo company…</p>
      )}

      {hydrated ? <OwnCompany /> : null}

      <p className="text-sm text-muted">
        New to the idea? <Link href="/guide" className="font-semibold text-accent underline">Read the guide</Link>.
      </p>
    </div>
  );
}
