'use client';

import { useRef, useState } from 'react';
import { OWN_WORKSPACE_ID } from '@/lib/agents/protocol';
import { workspaceSummary, type WorkspaceSummary } from '@/lib/client/demo';
import { clearOwnFile, loadOwnFile, saveOwnFile } from '@/lib/client/storage';
import { checkWorkspaceFile } from '@/lib/workspace/check';
import { MADE_UP_STATEMENT, WORKSPACE_LIMITS } from '@/lib/workspace/schema';
import { Button, cx, Notice } from '../ui';
import { DemoFileLink, JobStarter, statsLine } from '../workspace/workspace-ui';

interface Loaded {
  summary: WorkspaceSummary;
  warnings: string[];
}

function load(file: unknown): { ok: true; loaded: Loaded } | { ok: false; errors: string[] } {
  const checked = checkWorkspaceFile(file);
  if (!checked.ok) return checked;
  return { ok: true, loaded: { summary: workspaceSummary(checked.workspace, OWN_WORKSPACE_ID), warnings: checked.warnings } };
}

/** A file loaded earlier in this tab, still there after a run or a reload. */
function kept(): Loaded | undefined {
  const file = loadOwnFile();
  if (file === undefined) return undefined;
  const result = load(file);
  if (result.ok) return result.loaded;
  clearOwnFile();
  return undefined;
}

/**
 * Run the app on a company of your own, with no sign-in. The file is checked
 * here, kept in this tab only, and sent with each request of a run, where the
 * server checks it again. Nothing of it is stored on the server.
 *
 * Mount it only in the browser: it reads this tab's storage as it first renders.
 */
export function OwnCompany() {
  const input = useRef<HTMLInputElement>(null);
  const [loaded, setLoaded] = useState<Loaded | undefined>(kept);
  const [madeUp, setMadeUp] = useState(!!loaded);
  const [over, setOver] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);

  const read = async (file: File | undefined) => {
    if (!file) return;
    setErrors([]);
    if (!madeUp) {
      setErrors(['Tick the box first: confirm that the file holds only made-up or public data.']);
      return;
    }
    if (file.size > WORKSPACE_LIMITS.fileBytes) {
      setErrors([`This file is ${(file.size / 1_000_000).toFixed(1)} MB. The largest a workspace file can be is ${(WORKSPACE_LIMITS.fileBytes / 1_000_000).toFixed(1)} MB. A few dozen sample records per collection is enough.`]);
      return;
    }
    setBusy(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(await file.text());
      } catch {
        setErrors(['This file could not be read as JSON. A workspace file is a text file that starts with { and ends with }. Download the demo file to see the shape.']);
        return;
      }
      const result = load(parsed);
      if (!result.ok) {
        setErrors(result.errors);
        return;
      }
      if (!saveOwnFile(parsed)) {
        setErrors(['This browser has no room to keep the file for this tab. Try a smaller file, with fewer sample records.']);
        return;
      }
      setLoaded(result.loaded);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = '';
    }
  };

  const remove = () => {
    clearOwnFile();
    setLoaded(undefined);
    setErrors([]);
  };

  return (
    <section aria-labelledby="own-title" className="rounded-2xl border-2 border-accent/40 bg-accent-soft/40 p-5">
      <h2 id="own-title" className="font-display text-2xl font-bold">Or try it on your own company</h2>
      <p className="mt-1 max-w-3xl text-[15px]">
        Describe your company in one workspace file: its systems, the tools an agent could use, the people who own them and a few dozen made-up sample records. The quickest way is to copy the demo file and change it. No sign-in: the file stays in this tab and goes with each step of the run, and nothing of it is stored on the server.
      </p>

      {loaded ? (
        <div className="mt-4 space-y-4">
          <Notice tone="ok" role="status">
            <p><strong>{loaded.summary.companyName} is ready.</strong> It holds {statsLine(loaded.summary.stats)}.</p>
            {loaded.warnings.length ? (
              <details className="mt-1">
                <summary className="cursor-pointer text-sm">{loaded.warnings.length} thing{loaded.warnings.length === 1 ? '' : 's'} worth knowing about this file</summary>
                <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{loaded.warnings.map((w, i) => <li key={i}>{w}</li>)}</ul>
              </details>
            ) : null}
            <p className="mt-2"><Button size="sm" onClick={remove}>Use a different file</Button></p>
          </Notice>
          <JobStarter workspace={loaded.summary} />
        </div>
      ) : (
        <div
          onDragOver={(e) => { e.preventDefault(); setOver(true); }}
          onDragLeave={() => setOver(false)}
          onDrop={(e) => { e.preventDefault(); setOver(false); void read(e.dataTransfer.files[0]); }}
          className={cx('mt-4 rounded-xl border-2 border-dashed p-5 text-center transition-colors', over ? 'border-accent bg-accent-soft' : 'border-line bg-card/60')}
        >
          <p className="font-semibold">{busy ? 'Checking the file…' : 'Drop your workspace file here'}</p>
          <label className="mx-auto mt-3 flex max-w-xl items-start gap-2 rounded-lg border border-held/40 bg-held-soft/60 p-2.5 text-left text-sm">
            <input type="checkbox" checked={madeUp} onChange={(e) => setMadeUp(e.target.checked)} className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{MADE_UP_STATEMENT}</span>
          </label>
          <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
            <Button variant="primary" disabled={busy || !madeUp} title={madeUp ? undefined : 'Tick the box above first'} onClick={() => input.current?.click()}>Choose a file…</Button>
            <span className="text-sm text-muted">or</span>
            <DemoFileLink label="Download the demo file to copy from" />
          </div>
          <input ref={input} type="file" accept="application/json,.json" className="sr-only" aria-label="Workspace file" onChange={(e) => void read(e.target.files?.[0])} />
          <p className="mt-3 text-xs text-muted">During a run, the records an agent reads are sent to the AI model provider, which is why real data does not belong here. Never include passwords or API keys: a file that appears to hold one is refused.</p>
        </div>
      )}

      {errors.length ? (
        <div className="mt-3">
          <Notice tone="error" role="alert">
            <p className="font-semibold">The file was not accepted. {errors.length === 1 ? 'One thing to fix:' : `${errors.length} things to fix:`}</p>
            <ul className="mt-1 list-disc space-y-0.5 pl-5">{errors.map((e, i) => <li key={i} className="break-words">{e}</li>)}</ul>
          </Notice>
        </div>
      ) : null}
    </section>
  );
}
