'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AGENTS, DEMO_WORKSPACE_ID, STATIONS, type AgentId, type StationId } from '@/lib/agents/protocol';
import { APPETITE_IDS, STATUS_LABEL, type AppetiteId } from '@/lib/badge/schema';
import { api, ApiFailure, signInUrl } from '@/lib/client/api';
import { loadDemoWorkspace } from '@/lib/client/demo';
import { loadRecording } from '@/lib/client/recordings';
import { loadGuestRun, loadPendingJob, savePendingJob } from '@/lib/client/storage';
import { currentBadge, type RunState } from '@/lib/orchestrator/state';
import { takeOverPlan } from '@/lib/replay/fallback';
import { hasRecording } from '@/lib/replay/recording';
import { APPETITE_LABEL } from '@/lib/risk/appetite';
import { CHAPTERS } from '@/lib/ui/plain';
import { parseWorkspaceFile } from '@/lib/workspace/schema';
import { StatusPill } from '../site/status-pill';
import { Button, cx, DecisionTag, Notice, SectionTitle, shortDate } from '../ui';
import { useStoredChoice } from '../use-hydrated';
import { RunCatalogContext, RunRecordedContext } from './catalog-context';
import { LedgerDrawer } from './ledger-drawer';
import { JobPanel, ProvisioningPanel } from './panels';
import { ProbationPanel } from './probation';
import { ResultView } from './result';
import { SignoffPanel } from './signoff';
import { Orchestra } from './orchestra';
import { Narrator, SimpleRun } from './simple';
import { Roster, Stepper, StepList } from './stepper';
import { useRun, type SaveStatus } from './use-run';

type View = StationId | 'result';

function isAppetite(value: string | null | undefined): value is AppetiteId {
  return !!value && (APPETITE_IDS as readonly string[]).includes(value);
}

function CertificationPanel({ state, onResult }: { state: RunState; onResult: () => void }) {
  const v = state.verdict;
  if (!v) return <p className="text-sm text-muted">{state.station >= 5 ? 'The Auditor is checking the badge against the rules.' : 'Certification starts once the risk owner has signed.'}</p>;
  return (
    <div className="space-y-3">
      <Notice tone={v.status === 'not_certified' ? 'error' : 'ok'}>
        <p className="font-display text-lg font-bold">{STATUS_LABEL[v.status]}</p>
        <p>{v.review?.summary ?? 'The code rules decided this verdict.'}</p>
      </Notice>
      <ul className="grid gap-1.5 md:grid-cols-2">
        {v.rules.map((r) => (
          <li key={r.id} className="flex items-start gap-2 rounded-lg border border-line p-2 text-sm">
            <DecisionTag tone={r.pass ? (r.conditional ? 'held' : 'cleared') : 'denied'} label={`${r.id} ${r.pass ? (r.conditional ? 'Conditional' : 'Pass') : 'Fail'}`} />
            <span className="min-w-0"><span className="font-semibold">{r.title}.</span> <span className="break-words text-muted">{r.detail}</span></span>
          </li>
        ))}
      </ul>
      {v.conditions.length ? <Notice tone="warn"><strong>Conditions:</strong><ul className="mt-1 list-disc pl-5">{v.conditions.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul></Notice> : null}
      {state.phase === 'done' ? <Button variant="primary" onClick={onResult}>Open the result</Button> : null}
    </div>
  );
}

const VIEW_MODES = ['simple', 'detailed'] as const;
type ViewMode = (typeof VIEW_MODES)[number];

function ModeToggle({ mode, onChange }: { mode: ViewMode; onChange: (m: ViewMode) => void }) {
  return (
    <div role="group" aria-label="How much to show" className="inline-flex overflow-hidden rounded-lg border border-line text-sm font-semibold">
      {VIEW_MODES.map((m) => (
        <button key={m} type="button" onClick={() => onChange(m)} aria-pressed={mode === m} title={m === 'simple' ? 'The run told in plain words' : 'Every agent step, table and rule'} className={cx('px-3 py-1', mode === m ? 'bg-accent text-white' : 'bg-card text-ink hover:bg-sunk')}>
          {m === 'simple' ? 'Simple' : 'Detailed'}
        </button>
      ))}
    </div>
  );
}

const SAVE_TEXT: Record<SaveStatus, string> = {
  idle: '',
  saving: 'Saving…',
  saved: 'Saved to your account',
  error: 'Could not save. It will be tried again at the next step.',
};

/** A visitor with no account has no account to save to: the run is kept in the browser. */
const GUEST_SAVE_TEXT: Record<SaveStatus, string> = {
  idle: '',
  saving: '',
  saved: 'Kept in this browser',
  error: 'Too large to keep in this browser. It stays on this page until you leave it.',
};

/** Where a guest's run lives in the address bar, so a reload shows the kept run instead of starting a new one. */
const GUEST_LAST = 'last=1';

/**
 * The run page. With `guest`, it runs the built-in demo company for a visitor
 * with no account: nothing is read from or written to an account, and the
 * visitor is never sent to the sign-in page.
 */
export function RunScreen({ guest = false }: { guest?: boolean } = {}) {
  // Only the text of the query matters: the object itself may change between renders.
  const query = useSearchParams().toString();
  const router = useRouter();
  const run = useRun();
  const { state, pace, start, startRecording, restore, showEmpty, recorded } = run;
  const [mode, setMode] = useStoredChoice<ViewMode>('badge-office:view', 'simple', VIEW_MODES);
  const [picked, setPicked] = useState<{ view: View; station: number; phase: string } | undefined>();
  const [agent, setAgent] = useState<AgentId | undefined>();
  const [ledgerOpen, setLedgerOpen] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  // Do what the address asks for: show a saved run, or start a new one on a workspace.
  // The work waits one tick, so a development double-mount never starts two runs.
  const startedFor = useRef<string | undefined>(undefined);

  /**
   * A live run on the demo company that could not start, or stopped part way,
   * hands over to the recording of the same job, from the step it reached. The
   * visitor still ends on a finished result, and the banner says what happened.
   * A job with no recording keeps its failure notice.
   */
  const takeOver = useCallback(
    (jobId: string | undefined, final: RunState) => {
      if (!hasRecording(jobId)) return;
      Promise.all([loadRecording(jobId), loadDemoWorkspace()])
        .then(([recording, workspace]) => {
          const want = `watch=${jobId}`;
          startedFor.current = want;
          window.history.replaceState(null, '', `/try?${want}`);
          startRecording(recording, workspace.catalog, takeOverPlan(final));
        })
        .catch(() => undefined); // The recording could not be loaded: the live run's own notice stays.
    },
    [startRecording],
  );

  useEffect(() => {
    const timer = window.setTimeout(() => {
      // Already handled this address: a re-run of this effect must not start again.
      if (startedFor.current === query) return;
      startedFor.current = query;
      const params = new URLSearchParams(query);
      const runId = params.get('id');
      const workspaceId = params.get('workspace');
      const appetite = isAppetite(params.get('appetite')) ? (params.get('appetite') as AppetiteId) : 'balanced';

      const work = async () => {
        if (guest) {
          // A recording costs nothing to play, so the address may ask for one.
          const watch = params.get('watch');
          if (watch) {
            if (!hasRecording(watch)) {
              setProblem('There is no recording of that job. Pick a job to run instead.');
              return;
            }
            const [recording, workspace] = await Promise.all([loadRecording(watch), loadDemoWorkspace()]);
            startRecording(recording, workspace.catalog, { stepMode: params.get('step') === '1' });
            return;
          }
          // A guest's run starts only from a job queued by a click in this tab, never from the address.
          const queued = loadPendingJob();
          const pending = queued && queued.workspaceId === DEMO_WORKSPACE_ID && (queued.jobId || queued.jobText) ? queued : undefined;
          if (!pending) {
            // Nothing to start: show the run this browser kept, if there is one.
            const kept = loadGuestRun();
            if (kept) restore(kept.state, kept.catalog);
            else showEmpty();
            return;
          }
          // Used once: a reload of this page must not start the job again.
          savePendingJob(undefined);
          const workspace = await loadDemoWorkspace();
          start({
            workspaceId: DEMO_WORKSPACE_ID,
            workspace,
            jobId: pending.jobId,
            jobText: pending.jobText,
            appetite: isAppetite(pending.appetite) ? pending.appetite : 'balanced',
            stepMode: !!pending.stepMode,
            guest: true,
            onEnd: (final) => {
              if (final.phase === 'failed') takeOver(pending.jobId, final);
            },
          });
          return;
        }
        if (runId) {
          const saved = await api.getRun(runId);
          restore(saved.state, saved.catalog);
          return;
        }
        if (workspaceId) {
          const detail = await api.getWorkspace(workspaceId);
          const parsed = parseWorkspaceFile(detail.file);
          if (!parsed.ok) {
            setProblem('This workspace no longer passes the checks. Open it and upload the file again.');
            return;
          }
          const jobId = params.get('job') ?? undefined;
          const pending = jobId ? undefined : loadPendingJob();
          const jobText = pending && pending.workspaceId === workspaceId ? pending.jobText : undefined;
          if (!jobId && !jobText) {
            setProblem('No job was chosen for this run. Go back and pick a job or describe one.');
            return;
          }
          start({ workspaceId, workspace: parsed.workspace, jobId, jobText, appetite: isAppetite(pending?.appetite) ? pending.appetite : appetite, stepMode: params.get('step') === '1' });
          // The typed job has been used: a later visit to this address must not start it again.
          savePendingJob(undefined);
          return;
        }
        const runs = await api.listRuns();
        if (runs[0]) {
          const saved = await api.getRun(runs[0].id);
          restore(saved.state, saved.catalog);
        } else showEmpty();
      };

      work().catch((err: unknown) => {
        if (!guest && err instanceof ApiFailure && err.status === 401) {
          router.replace(signInUrl(`/run${query ? `?${query}` : ''}`));
          return;
        }
        setProblem(err instanceof ApiFailure ? err.message : 'The page could not load what it needs. Check your connection and try again.');
      });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [guest, query, router, start, startRecording, takeOver, restore, showEmpty]);

  const done = state.phase === 'done';
  const active = state.phase === 'running' || state.phase === 'awaiting_review' || state.phase === 'awaiting_signature';
  const simple = mode === 'simple';

  // Once a run has an id, the address names that run. A reload then shows the saved run instead of starting a new one.
  // A recording keeps its own address: reloading it simply plays it again.
  useEffect(() => {
    if (!state.runId || !active || recorded) return;
    const want = guest ? GUEST_LAST : `id=${state.runId}`;
    if (startedFor.current === want) return;
    startedFor.current = want;
    window.history.replaceState(null, '', `${guest ? '/try' : '/run'}?${want}`);
  }, [guest, state.runId, active, recorded]);

  // A live run is driven from this tab: closing or reloading it ends the run, so ask first.
  useEffect(() => {
    if (!active || recorded) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active, recorded]);

  // In the Simple view, bring the chapter that is happening now into sight.
  useEffect(() => {
    if (!simple || !active || state.station < 2) return;
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    document.getElementById(`chapter-${state.station}`)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
  }, [simple, active, state.station]);

  useEffect(() => {
    if (simple && done) window.scrollTo({ top: 0, behavior: 'auto' });
  }, [simple, done]);

  const auto: View = done ? 'result' : ((state.station || 1) as StationId);
  // A station the visitor picked is kept only until the run moves on.
  const view: View = picked && picked.station === state.station && picked.phase === state.phase ? picked.view : auto;
  const badge = currentBadge(state);
  const steps = agent ? state.steps.filter((s) => s.agent === agent) : view === 'result' ? [] : state.steps.filter((s) => s.station === view);
  const working = Object.entries(state.agents).filter(([, a]) => a.status === 'working').map(([id]) => AGENTS[id as AgentId].name);
  const stationName = STATIONS.find((s) => s.id === state.station)?.name;
  const again = guest ? '/try' : state.workspaceId ? `/workspaces/${state.workspaceId}` : '/dashboard';
  const saveText = (guest ? GUEST_SAVE_TEXT : SAVE_TEXT)[run.saveStatus];

  if (state.phase === 'idle') {
    return (
      <div className="mx-auto max-w-2xl space-y-4 py-10 text-center">
        <h1 className="font-display text-3xl font-bold">{problem ? 'This run could not start' : run.empty ? 'No runs yet' : 'Loading…'}</h1>
        {problem ? <Notice tone="warn" role="alert">{problem}</Notice> : null}
        {run.empty ? <p className="text-muted">A run takes an AI agent’s job through five steps and ends with a signed badge. {guest ? 'Pick a job on the demo company to start one.' : 'Start one from a workspace.'}</p> : null}
        {run.empty || problem ? (
          <div className="flex flex-wrap justify-center gap-2">
            <Link href={guest ? '/try' : '/dashboard'} className="inline-flex items-center rounded-lg border border-accent bg-accent px-5 py-3 font-semibold text-white">{guest ? 'Pick a job to run' : 'Go to your dashboard'}</Link>
            <Link href="/guide" className="inline-flex items-center rounded-lg border border-line bg-card px-5 py-3 font-semibold hover:bg-sunk">Read the guide</Link>
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <RunCatalogContext.Provider value={run.catalog}>
     <RunRecordedContext.Provider value={recorded}>
      <div className="space-y-3">
        <div className="no-print space-y-3">
          {!simple ? (
            <p className="sr-only" role="status" aria-live="polite">
              {done ? `Run finished. ${badge ? STATUS_LABEL[badge.status] : ''}` : `${stationName ? `Station ${state.station}, ${stationName}.` : ''} ${working.length ? `${working.join(' and ')} working.` : ''} ${state.phase === 'awaiting_review' ? 'A held action needs a decision.' : ''} ${state.phase === 'awaiting_signature' ? 'Waiting for the risk owner to sign.' : ''}`}
            </p>
          ) : null}

          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <h1 className="font-display text-2xl font-bold leading-tight">{state.jobName ?? state.jobSpec?.agentName ?? 'Custom job'}</h1>
            {recorded ? <StatusPill override="recording" /> : active ? <StatusPill override="live" /> : null}
            <span className="text-sm text-muted">{state.companyName}</span>
            {!simple && state.round ? <span className="rounded-full border border-line px-2.5 py-0.5 text-xs font-semibold">Round {state.round} of at most 3</span> : null}
            {!simple ? <span className="rounded-full border border-line px-2.5 py-0.5 text-xs">Appetite: {APPETITE_LABEL[state.appetite]}</span> : null}
            <span className="rounded-full border border-line px-2.5 py-0.5 font-mono text-xs" title={recorded ? 'How many times the AI model was called in the run that was recorded, out of the most a run may use' : 'How many times the AI model has been called in this run, out of the most a run may use'}>{state.usage.calls}/{state.usage.maxCalls} model calls{recorded ? ' when recorded' : ''}</span>
            {saveText ? <span className={cx('text-xs', run.saveStatus === 'error' ? 'text-denied' : 'text-muted')} role="status">{saveText}</span> : null}
            <span className="ml-auto flex flex-wrap items-center gap-2">
              <ModeToggle mode={mode} onChange={(m) => { setAgent(undefined); setMode(m); }} />
              <Button size="sm" onClick={() => setLedgerOpen(true)}>Ledger ({state.ledger.length})</Button>
              {active ? <Button size="sm" variant="danger" onClick={run.cancel}>Cancel</Button> : null}
              {!active ? <Link href={again} className="inline-flex items-center rounded-lg border border-accent bg-accent px-2.5 py-1 text-sm font-semibold text-white">Start another run</Link> : null}
            </span>
          </div>

          {recorded ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-masked/40 bg-masked-soft px-3 py-2 text-sm" role="note">
              <span>
                <strong>This is a recording.</strong> It replays a real run of this job, made on {shortDate(recorded.at)} with the model {recorded.model}. That run took {Math.round(recorded.durationMs / 1000)} seconds; the waits for the model are shortened here. No AI model is being called now. The name you sign with is your own.
              </span>
              <span className="flex flex-wrap items-center gap-3">
                {active ? (
                  <>
                    <label className="inline-flex cursor-pointer items-center gap-1.5">
                      <input type="checkbox" checked={pace.stepMode} onChange={(e) => run.setStepMode(e.target.checked)} className="h-4 w-4" />
                      Stop after each step
                    </label>
                    <Button size="sm" onClick={() => run.setPaused(!run.paused)} aria-pressed={run.paused}>{run.paused ? 'Resume' : 'Pause'}</Button>
                  </>
                ) : null}
                {guest ? <Link href="/try" className="font-semibold underline">Run it live instead</Link> : null}
              </span>
            </div>
          ) : active ? (
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 rounded-lg border border-line bg-card px-3 py-2 text-sm">
              <span className="text-muted">
                <strong className="text-ink">This is a live run.</strong> Each step waits for a real AI model, so the whole run usually takes two to four minutes. Keep this tab open.
                {guest && hasRecording(state.jobId) ? <> Short on time? <Link href={`/try?watch=${state.jobId}`} className="font-semibold text-accent underline">Watch the recording of this job instead (about a minute)</Link>.</> : null}
              </span>
              <label className="inline-flex cursor-pointer items-center gap-1.5">
                <input type="checkbox" checked={pace.stepMode} onChange={(e) => run.setStepMode(e.target.checked)} className="h-4 w-4" />
                Stop after each step so I can read it
              </label>
            </div>
          ) : null}
          {!simple && pace.waitingFor ? (
            <Notice tone="info" role="status">
              <div className="flex flex-wrap items-center gap-3">
                <span>Paused before step {pace.waitingFor}: {CHAPTERS[pace.waitingFor].title}.</span>
                <Button size="sm" variant="primary" onClick={run.continueRun}>Continue →</Button>
              </div>
            </Notice>
          ) : null}

          {guest && !active && !recorded ? (
            <p className="text-sm text-muted">
              You are on the demo company with no account, so this run is kept in this browser only. <Link href="/sign-up" className="font-semibold text-accent underline">Create an account</Link> to keep runs and badges, and to bring your own company.
            </p>
          ) : null}
          {state.banner ? <Notice tone={state.banner.tone} role="alert">{state.banner.text}</Notice> : null}
          {state.phase === 'failed' ? (
            <Notice tone="error" role="alert">
              <p><strong>The run stopped before the end.</strong> {state.error?.message ?? state.endReason}</p>
              <p className="mt-1">
                Everything up to this point is kept and stays viewable. <Link href={again} className="font-semibold underline">Start a new run</Link> when you are ready
                {guest && !hasRecording(state.jobId) ? <>, or <Link href="/try?watch=refund-agent" className="font-semibold underline">watch a recorded run of the Refund Agent</Link> to see a whole run now</> : null}.
              </p>
            </Notice>
          ) : null}
          {state.phase === 'stopped' ? <Notice tone="warn" role="status">{state.endReason ?? 'The run was stopped.'} <Link href={again} className="font-semibold underline">Start another</Link>.</Notice> : null}
          {!simple && state.phase === 'awaiting_review' && view !== 3 ? (
            <Notice tone="warn" role="alert">A held action needs your decision. <button type="button" className="font-semibold underline" onClick={() => setPicked({ view: 3, station: state.station, phase: state.phase })}>Go to Probation</button></Notice>
          ) : null}

          {simple ? (
            <>
              <Narrator state={state} pace={pace} onContinue={run.continueRun} />
              <Orchestra state={state} onPick={(id) => { setAgent(id); setMode('detailed'); }} />
            </>
          ) : (
            <Stepper state={state} view={view} onView={(v) => { setAgent(undefined); setPicked({ view: v, station: state.station, phase: state.phase }); }} />
          )}
        </div>

        {simple ? (
          <SimpleRun state={state} deadline={run.reviewDeadline} onDecide={run.decideReview} onSign={run.sign} onDetails={() => setMode('detailed')} onOpenLedger={() => setLedgerOpen(true)} />
        ) : (
          <div className="grid gap-3 lg:grid-cols-[270px_minmax(0,1fr)]">
            <div className="no-print order-2 lg:order-1">
              <Roster state={state} selected={agent} onSelect={setAgent} />
            </div>
            <div className="order-1 min-w-0 space-y-3 lg:order-2">
              <section className="card p-4" aria-label={view === 'result' ? 'Result' : STATIONS.find((s) => s.id === view)?.name}>
                {view === 1 ? <JobPanel state={state} /> : null}
                {view === 2 ? <ProvisioningPanel state={state} /> : null}
                {view === 3 ? <ProbationPanel state={state} deadline={run.reviewDeadline} onDecide={run.decideReview} /> : null}
                {view === 4 ? <SignoffPanel state={state} onSign={run.sign} /> : null}
                {view === 5 ? <CertificationPanel state={state} onResult={() => setPicked({ view: 'result', station: state.station, phase: state.phase })} /> : null}
                {view === 'result' ? <ResultView state={state} onOpenLedger={() => setLedgerOpen(true)} /> : null}
              </section>
              {view !== 'result' || agent ? (
                <section className="no-print card p-4">
                  <SectionTitle hint={agent ? <button type="button" className="underline" onClick={() => setAgent(undefined)}>Show this station’s steps</button> : 'Every step an agent took at this station'}>
                    {agent ? `${AGENTS[agent].name}: all steps` : 'Agent steps'}
                  </SectionTitle>
                  <StepList steps={steps} emptyText={active ? 'Waiting for the first step…' : 'No agent step was recorded here.'} />
                </section>
              ) : null}
            </div>
          </div>
        )}

        <LedgerDrawer ledger={state.ledger} runId={state.runId} open={ledgerOpen} onClose={() => setLedgerOpen(false)} />
      </div>
     </RunRecordedContext.Provider>
    </RunCatalogContext.Provider>
  );
}
