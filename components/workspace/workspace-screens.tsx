'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useState } from 'react';
import { api, ApiFailure, MAX_WORKSPACES_PER_USER, type Me, type WorkspaceDetail, type WorkspaceSummary } from '@/lib/client/api';
import { download } from '@/lib/client/storage';
import { Button, linkButton, Notice, shortDate } from '../ui';
import { useLoad } from '../use-load';
import { DemoFileLink, JobStarter, statsLine, UploadBox, WorkspaceContents } from './workspace-ui';

/** What a workspace file is, for someone who has never seen one. */
function FileExplainer() {
  return (
    <details className="card p-4">
      <summary className="cursor-pointer font-display text-lg font-bold">What is in a workspace file?</summary>
      <div className="mt-2 grid gap-3 text-sm md:grid-cols-2">
        <dl className="space-y-2">
          <div><dt className="font-semibold">Systems</dt><dd className="text-muted">The applications an agent could reach, such as a helpdesk, a payments system or email. Each has an owner.</dd></div>
          <div><dt className="font-semibold">Tools</dt><dd className="text-muted">The single actions on those systems, such as “refund an order” or “send an email”. Each is labelled with how risky it is.</dd></div>
          <div><dt className="font-semibold">People</dt><dd className="text-muted">Who holds which role, so the badge can name who owns a system and who approves an action.</dd></div>
        </dl>
        <dl className="space-y-2">
          <div><dt className="font-semibold">Sample records</dt><dd className="text-muted">A few dozen rows per kind of record (customers, orders, tickets) for the agent to rehearse on. Use sample or anonymised rows, not your live data.</dd></div>
          <div><dt className="font-semibold">Jobs (optional)</dt><dd className="text-muted">Ready-made agent jobs with test cases and the outcome a careful employee would reach. Without them, you describe a job and the app writes test cases from the records.</dd></div>
          <div><dt className="font-semibold">Who writes it?</dt><dd className="text-muted">Usually the person who knows your systems, once. The demo file is a complete example to copy from; the guide explains every part.</dd></div>
        </dl>
      </div>
      <p className="mt-3 flex flex-wrap gap-2"><DemoFileLink /><Link href="/guide#workspace-file" className={linkButton()}>Read about the file in the guide</Link></p>
    </details>
  );
}

/** All workspaces of the account, and the place to add one. */
export function WorkspacesScreen() {
  const load = useCallback((signal: AbortSignal) => api.listWorkspaces(signal), []);
  const { data, error, loading, reload } = useLoad(load);
  const [removing, setRemoving] = useState<string | undefined>();
  const [problem, setProblem] = useState<string | undefined>();

  const remove = async (w: WorkspaceSummary) => {
    if (!window.confirm(`Delete the workspace “${w.companyName}”? Runs and badges made with it are kept, but no new run can use it.`)) return;
    setRemoving(w.id);
    setProblem(undefined);
    try {
      await api.deleteWorkspace(w.id);
      reload();
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'The workspace could not be deleted. Please try again.');
    } finally {
      setRemoving(undefined);
    }
  };

  const full = (data?.length ?? 0) >= MAX_WORKSPACES_PER_USER;
  return (
    <div className="mx-auto max-w-5xl space-y-5">
      <div>
        <h1 className="font-display text-4xl font-bold">Workspaces</h1>
        <p className="mt-1 text-muted">A workspace is the company an agent will work in, described in one file. The app ships with none: you bring the file. Every run happens in a private sandbox copy of its sample records, never on a real system.</p>
      </div>

      <section aria-labelledby="add-title" className="space-y-3">
        <h2 id="add-title" className="font-display text-2xl font-bold">Add a workspace</h2>
        {full ? <Notice tone="warn">You have {MAX_WORKSPACES_PER_USER} workspaces, which is the most an account can hold. Delete one to add another.</Notice> : <UploadBox onDone={reload} />}
        <FileExplainer />
      </section>

      <section aria-labelledby="list-title">
        <h2 id="list-title" className="font-display text-2xl font-bold">Your workspaces</h2>
        {problem ? <div className="mt-2"><Notice tone="error" role="alert">{problem}</Notice></div> : null}
        {loading ? <p className="mt-2 text-muted">Loading…</p> : null}
        {error ? <div className="mt-2"><Notice tone="error" role="alert">{error}</Notice></div> : null}
        {data && data.length === 0 ? <p className="mt-2 text-muted">None yet. Upload a file above; the demo file is the quickest way to try the app.</p> : null}
        {data && data.length ? (
          <ul className="mt-3 grid gap-3 md:grid-cols-2">
            {data.map((w) => (
              <li key={w.id} className="card flex flex-col p-4">
                <h3 className="font-display text-lg font-bold">{w.companyName}</h3>
                <p className="text-sm text-muted">{statsLine(w.stats)}</p>
                <p className="mt-0.5 text-xs text-muted">Added {shortDate(w.createdAt)}</p>
                {!w.hasRecords ? <p className="mt-1 text-sm text-held">No sample records yet, so a run cannot start.</p> : null}
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link href={`/workspaces/${w.id}`} className={linkButton(true)}>Open and start a run →</Link>
                  <Button variant="danger" disabled={removing === w.id} onClick={() => void remove(w)}>{removing === w.id ? 'Deleting…' : 'Delete'}</Button>
                </div>
              </li>
            ))}
          </ul>
        ) : null}
      </section>
    </div>
  );
}

/** One workspace: start a run on it, and see everything the file holds. */
export function WorkspaceScreen({ id }: { id: string }) {
  const router = useRouter();
  const load = useCallback(async (signal: AbortSignal): Promise<{ detail: WorkspaceDetail; me: Me | null }> => {
    const [detail, me] = await Promise.all([api.getWorkspace(id, signal), api.me(signal)]);
    return { detail, me };
  }, [id]);
  const { data, error, loading } = useLoad(load);
  const [problem, setProblem] = useState<string | undefined>();

  if (loading) return <p className="py-10 text-center text-muted">Loading the workspace…</p>;
  if (error || !data) {
    return (
      <div className="mx-auto max-w-2xl space-y-3 py-8">
        <Notice tone="error" role="alert">{error ?? 'This workspace could not be loaded.'}</Notice>
        <Link href="/workspaces" className={linkButton()}>Back to your workspaces</Link>
      </div>
    );
  }
  const { detail, me } = data;

  const remove = async () => {
    if (!window.confirm(`Delete the workspace “${detail.companyName}”? Runs and badges made with it are kept, but no new run can use it.`)) return;
    try {
      await api.deleteWorkspace(detail.id);
      router.push('/workspaces');
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'The workspace could not be deleted. Please try again.');
    }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <p className="text-sm"><Link href="/workspaces" className="text-accent underline">Workspaces</Link> <span className="text-muted">/</span></p>
          <h1 className="font-display text-4xl font-bold">{detail.companyName}</h1>
          <p className="mt-1 text-muted">{statsLine(detail.stats)}. Added {shortDate(detail.createdAt)}.</p>
        </div>
        <span className="flex flex-wrap gap-2">
          <Button onClick={() => download(`${detail.companyName.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-workspace.json`, JSON.stringify(detail.file, null, 1))}>Download this file</Button>
          <Button variant="danger" onClick={() => void remove()}>Delete</Button>
        </span>
      </div>
      {problem ? <Notice tone="error" role="alert">{problem}</Notice> : null}

      <section aria-labelledby="run-title" className="space-y-3">
        <h2 id="run-title" className="font-display text-2xl font-bold">Start a run</h2>
        <p className="text-sm text-muted">A run takes one agent job through five steps: the job, the badge, the test, the signature, the verdict. It calls a real AI model and usually takes two to four minutes.</p>
        <JobStarter workspace={detail} me={me} />
      </section>

      <section aria-labelledby="inside-title" className="space-y-3">
        <h2 id="inside-title" className="font-display text-2xl font-bold">What is in this workspace</h2>
        <WorkspaceContents detail={detail} />
      </section>
    </div>
  );
}
