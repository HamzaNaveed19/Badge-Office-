'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { DEMO_WORKSPACE_ID } from '@/lib/agents/protocol';
import { APPETITE_IDS, type AppetiteId } from '@/lib/badge/schema';
import { DEMO_FILE_NAME, DEMO_FILE_URL, type WorkspaceSummary } from '@/lib/client/demo';
import { TRY_RUN_URL, queueDemoJob, savePendingJob } from '@/lib/client/storage';
import { MAX_JOB_CHARS, MIN_JOB_CHARS, screenText } from '@/lib/guard/input-screen';
import { hasRecording } from '@/lib/replay/recording';
import { APPETITES, APPETITE_LABEL } from '@/lib/risk/appetite';
import { liveBlocked, useHealth } from '../site/status-pill';
import { Button, linkButton, Notice } from '../ui';

export { DEMO_FILE_NAME, DEMO_FILE_URL };

/** The button that hands a visitor a ready-made file to try the app with. */
export function DemoFileLink({ primary = false, big = false, label = 'Download the demo file' }: { primary?: boolean; big?: boolean; label?: string }) {
  return (
    <a href={DEMO_FILE_URL} download={DEMO_FILE_NAME} className={linkButton(primary, big)}>
      <span aria-hidden="true" className="mr-1.5">⬇</span>
      {label}
    </a>
  );
}

/** What a workspace holds, in one line of plain words. */
export function statsLine(s: WorkspaceSummary['stats']): string {
  const n = (count: number, one: string, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;
  return `${n(s.systems, 'system')}, ${n(s.tools, 'tool')}, ${n(s.people, 'person', 'people')}, ${n(s.records, 'sample record')}, ${n(s.jobs, 'ready-made job')}`;
}

export function AppetitePicker({ value, onChange, id }: { value: AppetiteId; onChange: (v: AppetiteId) => void; id: string }) {
  return (
    <label htmlFor={id} className="text-sm">
      <span className="block text-xs font-semibold">How careful should the badge be?</span>
      <select id={id} value={value} onChange={(e) => onChange(e.target.value as AppetiteId)} className="mt-0.5 rounded-md border border-line bg-card px-2 py-1.5">
        {APPETITE_IDS.map((a) => (
          <option key={a} value={a}>{APPETITE_LABEL[a]}: the agent may move up to ${APPETITES[a].moneyPerDay.toLocaleString('en-US')} a day on its own</option>
        ))}
      </select>
    </label>
  );
}

const PLACEHOLDER = 'Example: Pay supplier invoices that match their purchase order. Approve up to 1,000 dollars on your own; anything larger goes to the Finance Controller. Never change a supplier’s bank details.';

/**
 * Choose what to run on a workspace, the demo company or the visitor's own:
 * one of its ready-made jobs, or a job described in plain words. Starting a
 * run is always a deliberate click, because each run uses one of the day's runs.
 */
export function JobStarter({ workspace }: { workspace: WorkspaceSummary }) {
  const router = useRouter();
  // The recordings are of the demo company's jobs; a job of the same name elsewhere is a different job.
  const recorded = (jobId: string) => workspace.id === DEMO_WORKSPACE_ID && hasRecording(jobId);
  const { health, loading } = useHealth();
  const [appetite, setAppetite] = useState<AppetiteId>('balanced');
  const [stepMode, setStepMode] = useState(false);
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);

  const blocked =
    liveBlocked(health, loading) ??
    (!workspace.hasRecords ? 'This workspace has no sample records yet, so an agent would have nothing to work on.' : undefined) ??
    (!workspace.confirmed ? 'Some tools in this workspace still need their risk labels confirmed.' : undefined);

  const screened = screenText(text, { label: 'The job description' });
  const problem = touched && text.trim().length > 0 && !screened.ok ? screened.reason : undefined;
  const warnings = screened.ok ? screened.warnings : [];

  /** A run starts from this click, not from the address. */
  const startDemoJob = (jobId: string) => {
    if (blocked) return;
    queueDemoJob(workspace.id, jobId, appetite, stepMode);
    router.push(TRY_RUN_URL);
  };

  const startCustom = () => {
    setTouched(true);
    if (!screened.ok || blocked) return;
    savePendingJob({ workspaceId: workspace.id, jobText: screened.text, appetite, ...(stepMode ? { stepMode: true } : {}) });
    router.push(TRY_RUN_URL);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-line bg-sunk/50 p-3">
        <AppetitePicker id={`appetite-${workspace.id}`} value={appetite} onChange={setAppetite} />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={stepMode} onChange={(e) => setStepMode(e.target.checked)} className="h-4 w-4" />
          Go one step at a time (the run waits for you after each step)
        </label>
      </div>
      {blocked ? <Notice tone="warn" role="status">{blocked}{workspace.id === DEMO_WORKSPACE_ID ? ' The recorded runs below still play: each is a real run made earlier, and it needs no AI model now.' : ''}</Notice> : null}

      {workspace.jobs.length ? (
        <div>
          <h3 className="font-display text-lg font-bold">Pick an agent to onboard</h3>
          <p className="text-sm text-muted">Each comes with test cases and the outcome a careful employee would reach, so the result can be checked exactly.</p>
          <ul className="mt-2 grid gap-3 md:grid-cols-2">
            {workspace.jobs.map((j) => (
              <li key={j.id} className="card flex flex-col p-4">
                <h4 className="font-display text-lg font-bold">{j.name}</h4>
                <dl className="mt-1 space-y-0.5 text-sm">
                  {j.summary ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">The agent</dt><dd>{j.summary}</dd></div> : null}
                  {j.risk ? <div className="flex gap-2"><dt className="w-20 shrink-0 text-muted">The danger</dt><dd>{j.risk}</dd></div> : null}
                </dl>
                <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
                  {blocked ? (
                    recorded(j.id) ? (
                      <Link href={`/try?watch=${j.id}`} className={linkButton(true)}>Watch the recorded run →</Link>
                    ) : (
                      <Button disabled title={blocked}>Start this run</Button>
                    )
                  ) : (
                    <Button variant="primary" onClick={() => startDemoJob(j.id)}>Run it live →</Button>
                  )}
                  {!blocked && recorded(j.id) ? <Link href={`/try?watch=${j.id}`} className="text-sm font-semibold text-accent underline">or watch a recording (about a minute)</Link> : null}
                </div>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      <section className="card p-4" aria-labelledby={`custom-${workspace.id}`}>
        <h3 id={`custom-${workspace.id}`} className="font-display text-lg font-bold">{workspace.jobs.length ? 'Or describe a job yourself' : 'Describe the agent’s job'}</h3>
        <p className="mt-0.5 text-sm text-muted">Say in plain words what the agent should do, as you would brief a new colleague. If this workspace has no tool for part of the job, you are told which part.</p>
        <label htmlFor={`job-${workspace.id}`} className="mt-3 block text-xs font-semibold">The agent’s job ({MIN_JOB_CHARS} to {MAX_JOB_CHARS} characters)</label>
        <textarea
          id={`job-${workspace.id}`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => setTouched(true)}
          rows={4}
          maxLength={MAX_JOB_CHARS + 50}
          placeholder={PLACEHOLDER}
          aria-invalid={!!problem}
          className="mt-0.5 w-full rounded-md border border-line bg-card p-2.5 text-sm"
        />
        <p className="mt-1 flex flex-wrap justify-between gap-2 text-xs text-muted">
          <span>Do not type passwords, API keys or personal details here.</span>
          <span className={text.length > MAX_JOB_CHARS ? 'text-denied' : ''}>{text.trim().length} / {MAX_JOB_CHARS}</span>
        </p>
        {problem ? <div className="mt-2"><Notice tone="error" role="alert">{problem}</Notice></div> : null}
        {warnings.map((w) => <div key={w} className="mt-2"><Notice tone="warn">{w}</Notice></div>)}
        <div className="mt-3">
          <Button variant="primary" onClick={startCustom} disabled={!!blocked || !screened.ok} title={blocked}>Start a run for this job →</Button>
        </div>
      </section>
    </div>
  );
}
