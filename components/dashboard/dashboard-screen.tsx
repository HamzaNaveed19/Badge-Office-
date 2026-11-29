'use client';

import Link from 'next/link';
import { useCallback } from 'react';
import { STATUS_LABEL, type BadgeStatus } from '@/lib/badge/schema';
import { api, type BadgeRow, type Me, type RunSummary, type WorkspaceSummary } from '@/lib/client/api';
import { cx, linkButton, Notice, shortDate } from '../ui';
import { useLoad } from '../use-load';
import { useStoredChoice } from '../use-hydrated';
import { DemoFileLink, statsLine, UploadBox } from '../workspace/workspace-ui';

interface Home {
  me: Me | null;
  workspaces: WorkspaceSummary[];
  runs: RunSummary[];
  badges: BadgeRow[];
}

const PHASE_PLAIN: Record<string, string> = {
  running: 'Interrupted',
  awaiting_review: 'Interrupted',
  // A stored run that was waiting for a signature cannot be picked up again: the page that drove it is gone.
  awaiting_signature: 'Left before signing',
  done: 'Finished',
  stopped: 'Stopped',
  failed: 'Did not finish',
};

export function runOutcome(run: RunSummary): { text: string; tone: 'ok' | 'warn' | 'bad' | 'plain' } {
  const status = run.badgeStatus as BadgeStatus | undefined;
  if (run.phase === 'done' && status) {
    const tone = status === 'issued' ? 'ok' : status === 'issued_with_conditions' || status === 'on_hold' ? 'warn' : status === 'not_certified' ? 'bad' : 'plain';
    return { text: STATUS_LABEL[status] ?? status, tone };
  }
  return { text: PHASE_PLAIN[run.phase] ?? run.phase, tone: run.phase === 'failed' ? 'bad' : 'plain' };
}

const TONE_CLS = { ok: 'bg-cleared-soft text-cleared', warn: 'bg-held-soft text-held', bad: 'bg-denied-soft text-denied', plain: 'bg-sunk text-muted' } as const;

export function RunRows({ runs }: { runs: RunSummary[] }) {
  return (
    <ul className="divide-y divide-line rounded-lg border border-line bg-card">
      {runs.map((r) => {
        const o = runOutcome(r);
        return (
          <li key={r.id}>
            <Link href={`/run?id=${r.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 text-sm hover:bg-sunk">
              <span className="font-semibold">{r.jobName ?? r.agentName ?? 'Custom job'}</span>
              <span className="text-muted">{r.companyName}</span>
              <span className={cx('rounded px-1.5 py-0.5 text-xs font-semibold', TONE_CLS[o.tone])}>{o.text}</span>
              <span className="ml-auto text-xs text-muted">{shortDate(r.startedAt ?? r.updatedAt)}</span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}

function Step({ n, done, title, children }: { n: number; done: boolean; title: string; children: React.ReactNode }) {
  return (
    <li className={cx('flex gap-3 rounded-xl border p-4', done ? 'border-cleared/40 bg-cleared-soft/40' : 'border-line bg-card')}>
      <span aria-hidden="true" className={cx('grid h-8 w-8 shrink-0 place-items-center rounded-full font-mono text-sm font-bold', done ? 'bg-cleared text-white' : 'bg-accent text-white')}>{done ? '✓' : n}</span>
      <div className="min-w-0 flex-1">
        <h3 className="font-display text-lg font-bold leading-tight">{title}{done ? <span className="ml-2 align-middle text-xs font-semibold text-cleared">Done</span> : null}</h3>
        <div className="mt-1 text-sm">{children}</div>
      </div>
    </li>
  );
}

/** The signed-in home: what to do next, and what the account already holds. */
export function DashboardScreen() {
  const load = useCallback(async (signal: AbortSignal): Promise<Home> => {
    const [me, workspaces, runs, badges] = await Promise.all([api.me(signal), api.listWorkspaces(signal), api.listRuns(signal), api.listBadges(signal)]);
    return { me, workspaces, runs, badges };
  }, []);
  const { data, error, loading, reload } = useLoad(load);
  const [guide] = useStoredChoice('badge-office:guide', 'new', ['new', 'seen'] as const);

  if (loading) return <p className="py-10 text-center text-muted">Loading your dashboard…</p>;
  if (error || !data) return <Notice tone="error" role="alert">{error ?? 'Your dashboard could not load.'}</Notice>;

  const { me, workspaces, runs, badges } = data;
  const first = workspaces[0];
  const name = me?.profile.fullName?.split(' ')[0];
  const guideDone = guide === 'seen' || !!me?.profile.guideSeenAt;
  const hasWorkspace = workspaces.length > 0;
  const hasRun = runs.length > 0;
  const hasBadge = badges.length > 0;
  const allDone = hasWorkspace && hasRun && hasBadge;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-4xl font-bold">{name ? `Welcome, ${name}` : 'Welcome'}</h1>
          <p className="mt-1 text-muted">Give an AI agent the access a careful manager would give a new hire: only what the job needs, tested first, and signed for by a named person.</p>
        </div>
        {me ? <span className="rounded-full border border-line bg-card px-3 py-1 text-sm" title="Each run calls a real AI model many times, so runs are limited per day.">{Math.max(0, me.usage.limit - me.usage.runsToday)} of {me.usage.limit} runs left today</span> : null}
      </div>

      <section aria-labelledby="start-title">
        <h2 id="start-title" className="font-display text-2xl font-bold">{allDone ? 'You have done the whole round' : 'Getting started'}</h2>
        <p className="text-sm text-muted">{allDone ? 'Run more jobs, or bring your own company’s file.' : 'Four steps. After the guide, your first run takes about ten minutes.'}</p>
        <ol className="mt-3 grid gap-3">
          <Step n={1} done={guideDone} title="Understand the idea (about 10 minutes, and you can skip it)">
            <p className="text-muted">The guide explains the problem, shows a real case, and walks through the five steps with an example. No technical knowledge needed.</p>
            <p className="mt-2"><Link href="/guide" className={linkButton(!guideDone)}>{guideDone ? 'Read the guide again' : 'Open the guide'}</Link></p>
          </Step>

          <Step n={2} done={hasWorkspace} title="Add a workspace: the company the agent will work in">
            {hasWorkspace ? (
              <p className="text-muted">You have {workspaces.length} workspace{workspaces.length === 1 ? '' : 's'}. <Link href="/workspaces" className="font-semibold text-accent underline">Manage workspaces</Link></p>
            ) : (
              <>
                <p className="text-muted">A workspace is one file that describes a company: its systems, the tools an agent could use, who owns them, and some sample records. New here? Download the demo file, look inside if you like, then upload it.</p>
                <div className="mt-3"><UploadBox onDone={reload} compact /></div>
              </>
            )}
          </Step>

          <Step n={3} done={hasRun} title="Run a job through the five steps">
            {first ? (
              <>
                <p className="text-muted">Pick a ready-made job or describe one. You will watch the badge being drafted and tested, approve or deny anything the agent may not do alone, and see the result.</p>
                <p className="mt-2"><Link href={`/workspaces/${first.id}`} className={linkButton(!hasRun)}>{hasRun ? 'Start another run' : `Choose a job in ${first.companyName}`} →</Link></p>
              </>
            ) : (
              <p className="text-muted">Available once you have a workspace.</p>
            )}
          </Step>

          <Step n={4} done={hasBadge} title="Sign the badge, then put it to use">
            <p className="text-muted">A run ends on hold until a named person types their name and accepts the risk that is left. The signed badge, its charter and the full log of the run are yours to download.</p>
            <p className="mt-2 flex flex-wrap gap-2">
              {hasBadge ? <Link href="/registry" className={linkButton()}>Open your badges</Link> : null}
              <Link href="/integrate" className={linkButton()}>How to use a badge in a real system</Link>
            </p>
          </Step>
        </ol>
      </section>

      {hasWorkspace ? (
        <section aria-labelledby="ws-title">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 id="ws-title" className="font-display text-2xl font-bold">Your workspaces</h2>
            <span className="flex gap-2"><DemoFileLink /><Link href="/workspaces" className={linkButton()}>Add or manage</Link></span>
          </div>
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {workspaces.slice(0, 4).map((w) => (
              <li key={w.id} className="card flex flex-col p-4">
                <h3 className="font-display text-lg font-bold">{w.companyName}</h3>
                <p className="text-sm text-muted">{statsLine(w.stats)}</p>
                <p className="mt-3"><Link href={`/workspaces/${w.id}`} className={linkButton(true)}>Open and start a run →</Link></p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {hasRun ? (
        <section aria-labelledby="runs-title">
          <h2 id="runs-title" className="font-display text-2xl font-bold">Recent runs</h2>
          <p className="text-sm text-muted">Every run is kept with its full log. Click one to open it.</p>
          <div className="mt-3"><RunRows runs={runs.slice(0, 6)} /></div>
        </section>
      ) : null}
    </div>
  );
}
