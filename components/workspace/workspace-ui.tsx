'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { APPETITE_IDS, type AppetiteId } from '@/lib/badge/schema';
import type { OpClass, Sensitivity } from '@/lib/catalog/schema';
import { api, ApiFailure, signInUrl, type Me, type WorkspaceDetail, type WorkspaceSummary } from '@/lib/client/api';
import { DEMO_FILE_NAME, DEMO_FILE_URL } from '@/lib/client/demo';
import { TRY_RUN_URL, queueDemoJob, savePendingJob } from '@/lib/client/storage';
import { MAX_JOB_CHARS, MIN_JOB_CHARS, screenText } from '@/lib/guard/input-screen';
import { hasRecording } from '@/lib/replay/recording';
import { APPETITES, APPETITE_LABEL } from '@/lib/risk/appetite';
import { MADE_UP_STATEMENT, WORKSPACE_LIMITS } from '@/lib/workspace/schema';
import { liveBlocked, useHealth } from '../site/status-pill';
import { Button, cx, linkButton, Notice } from '../ui';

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

/**
 * Upload a workspace file. The file is read in the browser, sent to the server
 * and checked there; every problem comes back as a sentence a person can act on.
 */
export function UploadBox({ onDone, compact = false }: { onDone?: (workspace: WorkspaceSummary) => void; compact?: boolean }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState<{ workspace: WorkspaceSummary; warnings: string[] } | undefined>();
  const [over, setOver] = useState(false);
  // Nothing is uploaded until the person has confirmed the file holds no real data. The server checks it again.
  const [madeUp, setMadeUp] = useState(false);

  const upload = async (file: File | undefined) => {
    if (!file) return;
    setErrors([]);
    setDone(undefined);
    if (!madeUp) {
      setErrors(['Tick the box first: confirm that the file holds only made-up or public data.']);
      return;
    }
    if (file.size > WORKSPACE_LIMITS.fileBytes) {
      setErrors([`This file is ${(file.size / 1_000_000).toFixed(1)} MB. The largest a workspace file can be is ${(WORKSPACE_LIMITS.fileBytes / 1_000_000).toFixed(1)} MB. A few dozen sample records per collection is enough.`]);
      return;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(await file.text());
    } catch {
      setErrors(['This file could not be read as JSON. A workspace file is a text file that starts with { and ends with }. Download the demo file to see the shape.']);
      return;
    }
    setBusy(true);
    try {
      const result = await api.createWorkspace({ file: parsed, madeUp: true });
      setDone(result);
      onDone?.(result.workspace);
    } catch (err) {
      if (err instanceof ApiFailure && err.signedOut) {
        window.location.assign(signInUrl());
        return;
      }
      setErrors(err instanceof ApiFailure ? (err.errors.length ? err.errors : [err.message]) : ['The upload did not work. Please try again.']);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  return (
    <div>
      <div
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void upload(e.dataTransfer.files[0]); }}
        className={cx('rounded-xl border-2 border-dashed p-5 text-center transition-colors', over ? 'border-accent bg-accent-soft' : 'border-line bg-sunk/50', compact && 'p-4')}
      >
        <p className="font-semibold">{busy ? 'Checking the file…' : 'Drop a workspace file here'}</p>
        <p className="mt-0.5 text-sm text-muted">A workspace file describes one company: its systems, the tools an agent could use, the people who own them and a few sample records.</p>
        <label className="mx-auto mt-3 flex max-w-xl items-start gap-2 rounded-lg border border-held/40 bg-held-soft/60 p-2.5 text-left text-sm">
          <input type="checkbox" checked={madeUp} onChange={(e) => setMadeUp(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
          <span>{MADE_UP_STATEMENT}</span>
        </label>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
          <Button variant="primary" disabled={busy || !madeUp} title={madeUp ? undefined : 'Tick the box above first'} onClick={() => input.current?.click()}>Choose a file…</Button>
          <span className="text-sm text-muted">or</span>
          <DemoFileLink label="Download the demo file to copy from" />
        </div>
        <input ref={input} type="file" accept="application/json,.json" className="sr-only" aria-label="Workspace file" onChange={(e) => void upload(e.target.files?.[0])} />
        <p className="mt-3 text-xs text-muted">The file is stored in your account and only you can see it. During a run, the records an agent reads are sent to the AI model provider, which is why real data does not belong here. Never include passwords or API keys: a file that appears to hold one is refused.</p>
      </div>

      {errors.length ? (
        <div className="mt-3">
          <Notice tone="error" role="alert">
            <p className="font-semibold">The file was not accepted. {errors.length === 1 ? 'One thing to fix:' : `${errors.length} things to fix:`}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{errors.map((e, i) => <li key={i} className="break-words">{e}</li>)}</ul>
          </Notice>
        </div>
      ) : null}

      {done ? (
        <div className="mt-3">
          <Notice tone="ok" role="status">
            <p><strong>{done.workspace.companyName} is ready.</strong> It holds {statsLine(done.workspace.stats)}.</p>
            {done.warnings.length ? (
              <details className="mt-1">
                <summary className="cursor-pointer text-sm">{done.warnings.length} thing{done.warnings.length === 1 ? '' : 's'} worth knowing about this file</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{done.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </details>
            ) : null}
            <p className="mt-2"><Link href={`/workspaces/${done.workspace.id}`} className={linkButton(true)}>Open it and start a run →</Link></p>
          </Notice>
        </div>
      ) : null}
    </div>
  );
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
 * Choose what to run on a workspace: one of its ready-made jobs, or a job
 * described in plain words. Starting a run is always a deliberate click,
 * because each run uses one of the day's runs.
 *
 * With `guest`, the workspace is the built-in demo company and the run starts
 * on the public page, with no account.
 */
export function JobStarter({ workspace, me, guest = false }: { workspace: WorkspaceSummary; me?: Me | null; guest?: boolean }) {
  const router = useRouter();
  const { health, loading } = useHealth();
  const [appetite, setAppetite] = useState<AppetiteId>('balanced');
  const [stepMode, setStepMode] = useState(false);
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);

  const left = me ? Math.max(0, me.usage.limit - me.usage.runsToday) : undefined;
  const blocked =
    liveBlocked(health, loading) ??
    (!workspace.hasRecords ? 'This workspace has no sample records yet, so an agent would have nothing to work on.' : undefined) ??
    (!workspace.confirmed ? 'Some tools in this workspace still need their risk labels confirmed.' : undefined) ??
    (left === 0 ? `You have used all ${me?.usage.limit} runs for today. One frees up 24 hours after each run started.` : undefined);

  const screened = screenText(text, { label: 'The job description' });
  const problem = touched && text.trim().length > 0 && !screened.ok ? screened.reason : undefined;
  const warnings = screened.ok ? screened.warnings : [];
  const extra = `&appetite=${appetite}${stepMode ? '&step=1' : ''}`;

  /** On the public page a run starts from this click, not from the address. */
  const startDemoJob = (jobId: string) => {
    if (blocked) return;
    queueDemoJob(workspace.id, jobId, appetite, stepMode);
    router.push(TRY_RUN_URL);
  };

  const startCustom = () => {
    setTouched(true);
    if (!screened.ok || blocked) return;
    savePendingJob({ workspaceId: workspace.id, jobText: screened.text, appetite, ...(guest && stepMode ? { stepMode: true } : {}) });
    router.push(guest ? TRY_RUN_URL : `/run?workspace=${workspace.id}${stepMode ? '&step=1' : ''}`);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3 rounded-lg border border-line bg-sunk/50 p-3">
        <AppetitePicker id={`appetite-${workspace.id}`} value={appetite} onChange={setAppetite} />
        <label className="inline-flex cursor-pointer items-center gap-2 text-sm">
          <input type="checkbox" checked={stepMode} onChange={(e) => setStepMode(e.target.checked)} className="h-4 w-4" />
          Go one step at a time (the run waits for you after each step)
        </label>
        {left !== undefined ? <span className="text-sm text-muted" title="Each run calls a real AI model many times, so runs are limited per day.">{left} of {me?.usage.limit} runs left today</span> : null}
      </div>
      {blocked ? <Notice tone="warn" role="status">{blocked}{guest ? ' The recorded runs below still play: each is a real run made earlier, and it needs no AI model now.' : ''}</Notice> : null}

      {workspace.jobs.length ? (
        <div>
          <h3 className="font-display text-lg font-bold">{guest ? 'Pick an agent to onboard' : 'Ready-made jobs in this workspace'}</h3>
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
                    guest && hasRecording(j.id) ? (
                      <Link href={`/try?watch=${j.id}`} className={linkButton(true)}>Watch the recorded run →</Link>
                    ) : (
                      <Button disabled title={blocked}>Start this run</Button>
                    )
                  ) : guest ? (
                    <Button variant="primary" onClick={() => startDemoJob(j.id)}>Run it live →</Button>
                  ) : (
                    <Link href={`/run?workspace=${workspace.id}&job=${j.id}${extra}`} className={linkButton(true)}>Start this run →</Link>
                  )}
                  {guest && !blocked && hasRecording(j.id) ? <Link href={`/try?watch=${j.id}`} className="text-sm font-semibold text-accent underline">or watch a recording (about a minute)</Link> : null}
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

const CLASS_PLAIN: Record<OpClass, string> = {
  read: 'Looks up one record',
  search: 'Searches records',
  export: 'Exports many records at once',
  create: 'Creates a record',
  update: 'Changes a record',
  delete: 'Deletes a record',
  send: 'Sends a message',
  pay: 'Moves money',
  execute: 'Runs a system action',
  admin: 'Changes permissions or settings',
};

const SENSITIVITY_PLAIN: Record<Sensitivity, { text: string; cls: string }> = {
  public: { text: 'Public', cls: 'bg-sunk text-muted' },
  internal: { text: 'Internal', cls: 'bg-sunk text-ink' },
  confidential: { text: 'Confidential', cls: 'bg-held-soft text-held' },
  restricted: { text: 'Most sensitive', cls: 'bg-denied-soft text-denied' },
};

/** Everything in a workspace file, laid out for a person who did not write it. */
export function WorkspaceContents({ detail }: { detail: WorkspaceDetail }) {
  const { file } = detail;
  const people = new Map(file.people.map((p) => [p.role, p.name]));
  return (
    <div className="space-y-4">
      {file.about ? <Notice tone="info"><p className="text-sm leading-relaxed">{file.about}</p></Notice> : null}
      {detail.warnings.length ? (
        <Notice tone="warn">
          <p className="font-semibold">Worth knowing about this file</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{detail.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
        </Notice>
      ) : null}

      <details className="card p-4" open>
        <summary className="cursor-pointer font-display text-lg font-bold">Systems and their owners ({file.systems.length})</summary>
        <p className="mt-1 text-sm text-muted">A system is one application an agent could reach. Each has an owner, who answers for the system, and a data owner, who answers for what is stored in it.</p>
        <div className="mt-2 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead><tr className="border-b border-line text-xs uppercase tracking-wider text-muted"><th className="py-1.5 pr-3">System</th><th className="py-1.5 pr-3">Holds</th><th className="py-1.5 pr-3">Owner</th><th className="py-1.5">Data owner</th></tr></thead>
            <tbody>
              {file.systems.map((s) => (
                <tr key={s.id} className="border-b border-line align-top">
                  <td className="py-1.5 pr-3 font-semibold">{s.name}</td>
                  <td className="py-1.5 pr-3 text-muted">{s.holds ?? '—'}</td>
                  <td className="py-1.5 pr-3">{people.get(s.ownerRole) ?? <span className="text-denied">nobody named</span>} <span className="text-xs text-muted">({s.ownerRole})</span></td>
                  <td className="py-1.5">{people.get(s.dataOwnerRole) ?? <span className="text-denied">nobody named</span>} <span className="text-xs text-muted">({s.dataOwnerRole})</span></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>

      <details className="card p-4">
        <summary className="cursor-pointer font-display text-lg font-bold">Tools an agent could use ({file.tools.length})</summary>
        <p className="mt-1 text-sm text-muted">A tool is one action on one system. The labels say how risky it is: what kind of action, how sensitive the data, whether it can be undone, and whether it reaches outside the company. Badge Office decides limits from these labels, so they must be right.</p>
        <div className="mt-2 space-y-3">
          {file.systems.map((s) => {
            const tools = file.tools.filter((t) => t.system === s.id);
            if (!tools.length) return null;
            return (
              <div key={s.id}>
                <h4 className="text-xs font-bold uppercase tracking-wider text-muted">{s.name}</h4>
                <ul className="mt-1 divide-y divide-line rounded-lg border border-line">
                  {tools.map((t) => (
                    <li key={t.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-3 py-1.5 text-sm">
                      <span className="font-mono text-xs">{t.id}</span>
                      <span className="min-w-0 flex-1 text-muted">{t.description}</span>
                      <span className="flex flex-wrap gap-1 text-xs">
                        <span className="rounded bg-accent-soft px-1.5 py-0.5 text-accent-strong">{CLASS_PLAIN[t.class]}</span>
                        <span className={cx('rounded px-1.5 py-0.5', SENSITIVITY_PLAIN[t.sensitivity].cls)}>{SENSITIVITY_PLAIN[t.sensitivity].text}</span>
                        {!t.reversible ? <span className="rounded bg-denied-soft px-1.5 py-0.5 text-denied">Cannot be undone</span> : null}
                        {t.external ? <span className="rounded bg-held-soft px-1.5 py-0.5 text-held">Reaches outside</span> : null}
                        {t.bulk ? <span className="rounded bg-held-soft px-1.5 py-0.5 text-held">Many records at once</span> : null}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>
            );
          })}
        </div>
      </details>

      <details className="card p-4">
        <summary className="cursor-pointer font-display text-lg font-bold">Sample records ({detail.stats.records})</summary>
        <p className="mt-1 text-sm text-muted">The agent rehearses on a private copy of these rows. Nothing it does here reaches a real system, and the copy is thrown away after each run.</p>
        <ul className="mt-2 flex flex-wrap gap-1.5 text-sm">
          {Object.entries(file.records).map(([name, list]) => (
            <li key={name} className="rounded-full border border-line px-2.5 py-0.5"><span className="font-mono text-xs">{name}</span> <span className="text-muted">{list.length}</span></li>
          ))}
        </ul>
      </details>
    </div>
  );
}
