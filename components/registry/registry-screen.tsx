'use client';

import Link from 'next/link';
import { useCallback, useState } from 'react';
import { expire, isPastExpiry, recertify, requireReview, revoke, signRecertified, type Recertification } from '@/lib/badge/recertify';
import { STATUS_LABEL, type Badge } from '@/lib/badge/schema';
import { signatureStatement } from '@/lib/badge/statement';
import type { Catalog } from '@/lib/catalog/schema';
import { api, ApiFailure, type BadgeRow } from '@/lib/client/api';
import { download } from '@/lib/client/storage';
import { perimeterSweep } from '@/lib/gateway/sweep';
import { describeBound } from '@/lib/risk/bound';
import { parseWorkspaceFile } from '@/lib/workspace/schema';
import { BadgeCard } from '../run/badge-card';
import { DiffList } from '../run/panels';
import { Button, linkButton, Notice, Op, shortDate, StatusStamp } from '../ui';
import { useLoad } from '../use-load';

/**
 * The tools of the company a badge was designed against: the copy kept with
 * the run that issued it, or else the workspace as it is now.
 */
async function catalogFor(row: BadgeRow): Promise<Catalog | undefined> {
  if (row.runId) {
    try {
      const run = await api.getRun(row.runId);
      if (run.catalog) return run.catalog;
    } catch {
      /* the run was deleted: fall through to the workspace */
    }
  }
  if (row.workspaceId) {
    try {
      const parsed = parseWorkspaceFile((await api.getWorkspace(row.workspaceId)).file);
      if (parsed.ok) return parsed.workspace.catalog;
    } catch {
      /* the workspace was deleted */
    }
  }
  return undefined;
}

function Entry({ row, now, onSaved, onRemoved }: { row: BadgeRow; now: number; onSaved: () => void; onRemoved: () => void }) {
  const [open, setOpen] = useState(false);
  const [manage, setManage] = useState(false);
  const [catalog, setCatalog] = useState<Catalog | null | undefined>();
  const [tool, setTool] = useState('');
  const [draft, setDraft] = useState<Recertification | undefined>();
  const [name, setName] = useState('');
  const [title, setTitle] = useState('');
  const [accepted, setAccepted] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | undefined>();

  // A badge past its date is expired, whatever was last stored.
  const stored = row.badge;
  const live = stored.status === 'issued' || stored.status === 'issued_with_conditions';
  const badge: Badge = live && isPastExpiry(stored, now) ? expire(stored, now) : stored;
  const added = row.addedTools;
  const active = badge.status === 'issued' || badge.status === 'issued_with_conditions';
  const outOfService = badge.status === 'review_required' || badge.status === 'expired' || badge.status === 'revoked';
  const candidates = catalog ? catalog.operations.filter((op) => !badge.grants.some((g) => g.op === op.id) && !added.includes(op.id)) : [];
  // Proof that an out-of-service badge allows nothing: the code sweep over every tool.
  const sweep = catalog && outOfService ? perimeterSweep(badge, catalog, now) : undefined;

  const save = async (next: Badge, addedTools: string[]) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await api.saveBadge({ badge: next, addedTools, runId: row.runId, workspaceId: row.workspaceId, companyName: row.companyName });
      onSaved();
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'The change could not be saved. Please try again.');
    } finally {
      setBusy(false);
    }
  };

  const openManage = async () => {
    setManage(true);
    if (catalog === undefined) setCatalog((await catalogFor(row)) ?? null);
  };

  const connect = () => {
    if (!tool) return;
    void save(requireReview(badge), [...added, tool]);
    setTool('');
    setDraft(undefined);
  };

  const sign = () => {
    if (!draft || !name.trim() || !title.trim() || !accepted) return;
    void save(signRecertified(draft.badge, name, title, Date.now()), []);
    setDraft(undefined);
    setName('');
    setTitle('');
  };

  const remove = async () => {
    if (!window.confirm(`Remove the badge for ${badge.agent.name} from your account? Download the policy file first if you still need it.`)) return;
    setBusy(true);
    try {
      await api.deleteBadge(row.badgeId);
      onRemoved();
    } catch (err) {
      setProblem(err instanceof ApiFailure ? err.message : 'The badge could not be removed. Please try again.');
      setBusy(false);
    }
  };

  return (
    <li className="card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="font-display text-xl font-bold">{badge.agent.name}</h2>
          <p className="text-sm text-muted">{row.companyName} · {badge.badgeId} · version {badge.version}</p>
          <p className="mt-1 text-sm">The most it can do in one day: {describeBound(badge.residualRisk)}.</p>
          <p className="text-sm text-muted">
            {badge.validity.issuedAt ? `Issued ${shortDate(badge.validity.issuedAt)}. ` : ''}
            {badge.validity.expiresAt ? `Expires ${shortDate(badge.validity.expiresAt)}. ` : ''}
            Signed by: {badge.owners.riskOwner?.name ?? 'nobody yet'}.
          </p>
        </div>
        <StatusStamp status={badge.status} />
      </div>

      {outOfService ? (
        <div className="mt-3">
          <Notice tone="warn" role="status">
            <strong>{STATUS_LABEL[badge.status]}.</strong>{' '}
            {badge.status === 'review_required' ? `A tool was added to the agent after the badge was issued (${added.join(', ')}), so the badge is out of service until someone re-certifies it.` : badge.status === 'expired' ? 'The badge is past its expiry date and must be re-certified.' : 'The badge was revoked.'}{' '}
            {sweep ? <>While it is out of service every call is refused: of {sweep.total} tools, {sweep.denied} are denied and {sweep.allowed + sweep.masked + sweep.held} are allowed or held.</> : null}
          </Notice>
        </div>
      ) : null}
      {problem ? <div className="mt-3"><Notice tone="error" role="alert">{problem}</Notice></div> : null}

      <div className="mt-3 flex flex-wrap items-end gap-2">
        <Button size="sm" onClick={() => setOpen((x) => !x)} aria-expanded={open}>{open ? 'Hide the badge' : 'Open the badge'}</Button>
        <Button size="sm" onClick={() => download(`badge-${badge.badgeId}.json`, JSON.stringify(badge, null, 2))}>Download the policy file</Button>
        {row.runId ? <Link href={`/run?id=${row.runId}`} className={linkButton()}>Open the run that issued it</Link> : null}
        <Button size="sm" onClick={() => (manage ? setManage(false) : void openManage())} aria-expanded={manage}>{manage ? 'Close' : 'Manage…'}</Button>
      </div>

      {manage ? (
        <section className="mt-3 rounded-lg border border-line bg-sunk/50 p-3">
          <h3 className="font-semibold">Keep this badge honest</h3>
          <p className="mt-0.5 text-sm text-muted">A badge describes one agent with one set of tools for a limited time. When that changes, the badge must be looked at again.</p>
          {catalog === undefined ? <p className="mt-2 text-sm text-muted">Loading the company’s tools…</p> : null}
          {catalog === null ? <p className="mt-2 text-sm text-muted">The run and the workspace this badge came from were deleted, so it can be revoked or removed here but not re-certified.</p> : null}
          <div className="mt-3 flex flex-wrap items-end gap-2">
            {catalog && (active || badge.status === 'review_required') ? (
              <span className="flex items-end gap-1.5">
                <label className="text-xs">
                  <span className="block font-semibold">The agent was given another tool</span>
                  <select value={tool} onChange={(e) => setTool(e.target.value)} className="mt-0.5 max-w-64 rounded-md border border-line bg-card px-2 py-1 text-sm">
                    <option value="">Choose the tool…</option>
                    {candidates.map((op) => <option key={op.id} value={op.id}>{op.id}: {op.description.slice(0, 60)}</option>)}
                  </select>
                </label>
                <Button size="sm" onClick={connect} disabled={!tool || busy}>Record it</Button>
              </span>
            ) : null}
            {catalog && (badge.status === 'review_required' || badge.status === 'expired') && !draft ? <Button size="sm" variant="primary" disabled={busy} onClick={() => { setDraft(recertify(badge, added, catalog)); setAccepted(false); }}>Re-certify</Button> : null}
            {active ? <Button size="sm" variant="danger" disabled={busy} onClick={() => void save(revoke(badge), added)}>Revoke</Button> : null}
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>Remove from my account</Button>
          </div>
        </section>
      ) : null}

      {draft ? (
        <section className="mt-4 rounded-lg border border-accent/40 bg-accent-soft/40 p-3">
          <h3 className="font-semibold">Re-certification: version {draft.badge.version}</h3>
          <p className="mt-0.5 text-sm text-muted">
            Only the change is looked at again, by code: each new tool gets one permission with the strictest default limits, and anything risky needs a person’s approval. No AI model is called. The new version stays on hold until a person signs.
          </p>
          <div className="mt-2"><DiffList diff={draft.diff} /></div>
          <p className="mt-2 text-sm">The most it could then do in one day: <strong>{describeBound(draft.badge.residualRisk)}</strong>.</p>
          <form className="mt-3" onSubmit={(e) => { e.preventDefault(); sign(); }}>
            <div className="flex flex-wrap gap-3">
              <label className="text-sm"><span className="block text-xs font-semibold">Your name</span><input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} placeholder="Type your name" className="mt-0.5 w-56 rounded-md border border-line bg-card px-2.5 py-1.5" /></label>
              <label className="text-sm"><span className="block text-xs font-semibold">Your role</span><input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="For example, Head of Operations" className="mt-0.5 w-56 rounded-md border border-line bg-card px-2.5 py-1.5" /></label>
            </div>
            <label className="mt-2 flex items-start gap-2 text-sm"><input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="mt-1 h-4 w-4" /><span>{signatureStatement(draft.badge)}</span></label>
            <div className="mt-2 flex gap-2">
              <Button type="submit" variant="primary" disabled={!name.trim() || !title.trim() || !accepted || busy}>Sign and re-issue</Button>
              <Button onClick={() => setDraft(undefined)}>Cancel</Button>
            </div>
          </form>
        </section>
      ) : null}

      {open ? <div className="mt-4"><BadgeCard badge={badge} companyName={row.companyName} /></div> : null}
    </li>
  );
}

/** Badges signed in this account, with their status (F-30), and re-certification when a tool is added or the badge expires (F-28). */
export function RegistryScreen() {
  const load = useCallback((signal: AbortSignal) => api.listBadges(signal), []);
  const { data, error, loading, reload } = useLoad(load);
  const [now] = useState(() => Date.now());

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <h1 className="font-display text-4xl font-bold">Your badges</h1>
        <p className="mt-1 text-muted">
          Every badge a named person has signed in this account. A badge is not forever: when the agent is given a new tool, or the badge passes its expiry date, it goes out of service until someone re-certifies it. <Op>Review required</Op> and <Op>Expired</Op> badges allow nothing.
        </p>
      </div>
      {loading ? <p className="text-muted">Loading your badges…</p> : null}
      {error ? <Notice tone="error" role="alert">{error}</Notice> : null}
      {data && data.length === 0 ? (
        <div className="card p-6 text-center">
          <p className="font-display text-xl font-bold">No badges yet</p>
          <p className="mt-1 text-muted">A badge appears here once a run ends with a signature. Start a run from one of your workspaces.</p>
          <p className="mt-3"><Link href="/dashboard" className={linkButton(true)}>Go to your dashboard</Link></p>
        </div>
      ) : null}
      {data && data.length ? (
        <ul className="space-y-3">
          {data.map((row) => <Entry key={`${row.badgeId}-${row.version}-${row.status}-${row.updatedAt}`} row={row} now={now} onSaved={reload} onRemoved={reload} />)}
        </ul>
      ) : null}
    </div>
  );
}
