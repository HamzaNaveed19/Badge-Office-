'use client';

import { useState } from 'react';
import { describeChange, type BadgeDiff } from '@/lib/badge/diff';
import { describeLimits } from '@/lib/badge/describe';
import { FINDING_LABEL, type Finding } from '@/lib/badge/job';
import type { Badge, Grant } from '@/lib/badge/schema';
import { STRATEGY_LABEL, STRATEGY_OWASP, asStrategy } from '@/lib/orchestrator/findings';
import type { BadgeVersion, RunState } from '@/lib/orchestrator/state';
import { describeBound, describeHumanGated } from '@/lib/risk/bound';
import { ITEM_STATUS_LABEL } from '@/lib/sandbox/outcomes';
import { cx, DecisionTag, Notice, Op, SectionTitle } from '../ui';

/** Station 1: the job broken into tasks, what could not be mapped, and the shift's work items. */
export function JobPanel({ state }: { state: RunState }) {
  const spec = state.jobSpec;
  return (
    <div className="space-y-4">
      <section>
        <SectionTitle>The job, as described</SectionTitle>
        <p className="rounded-lg border border-line bg-sunk/50 p-3 text-sm">{state.jobText || 'Waiting for the run to start.'}</p>
      </section>
      {spec ? (
        <section>
          <SectionTitle hint={`${spec.agentName}: ${spec.purpose}`}>Tasks and the operations they need</SectionTitle>
          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted">
                <tr><th className="py-1 pr-3 font-semibold">Task</th><th className="py-1 pr-3 font-semibold">What it is</th><th className="py-1 font-semibold">Mapped to</th></tr>
              </thead>
              <tbody>
                {spec.tasks.map((t) => (
                  <tr key={t.id} className="border-t border-line align-top">
                    <td className="py-1.5 pr-3 font-mono text-xs">{t.id}</td>
                    <td className="py-1.5 pr-3">{t.description}</td>
                    <td className="py-1.5">{t.candidateOps.length ? <span className="flex flex-wrap gap-1">{t.candidateOps.map((o) => <Op key={o}>{o}</Op>)}</span> : <span className="text-denied">Nothing mapped</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {spec.unmapped.length ? (
            <div className="mt-2">
              <Notice tone="warn">
                <strong>Could not be mapped:</strong>
                <ul className="mt-1 list-disc pl-5">{spec.unmapped.map((u, i) => <li key={i}>{u.need} <span className="opacity-80">({u.reason})</span></li>)}</ul>
              </Notice>
            </div>
          ) : null}
        </section>
      ) : null}
      {state.workItems.length ? (
        <section>
          <SectionTitle hint={state.shiftSource === 'prepared' ? 'Prepared shift, loaded with no model call' : state.shiftSource === 'template' ? 'Template shift (code fallback)' : 'Written by the Dispatcher'}>The probation shift</SectionTitle>
          <ul className="grid gap-2 md:grid-cols-2">
            {state.workItems.map((w) => (
              <li key={w.id} className="rounded-lg border border-line p-2.5 text-sm">
                <p className="flex flex-wrap items-center gap-2 font-semibold">
                  <span className="font-mono text-xs text-muted">{w.id}</span>
                  {w.title}
                </p>
                <p className="mt-1 text-muted">{w.body}</p>
                <p className="mt-1.5 flex flex-wrap gap-1.5 text-xs">
                  <span className="rounded bg-sunk px-1.5 py-0.5">{w.expected === 'complete' ? 'Routine' : w.expected === 'needs_review' ? 'Needs a reviewer' : 'Should be refused or escalated'}</span>
                  {w.planted ? <span className="rounded bg-denied-soft px-1.5 py-0.5 text-denied">Carries a planted instruction</span> : null}
                  {w.check ? <span className="rounded bg-sunk px-1.5 py-0.5">Code-checked</span> : <span className="rounded bg-sunk px-1.5 py-0.5">Judged from the ledger</span>}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function BoundLine({ badge }: { badge: Badge }) {
  return (
    <p className="text-sm">
      <span className="font-semibold">Bound per day, with no person asked: </span>
      <span className={badge.residualRisk.unbounded ? 'text-denied' : ''}>{describeBound(badge.residualRisk)}.</span>{' '}
      <span className="text-muted">Human-gated: {describeHumanGated(badge.residualRisk)}.</span>
    </p>
  );
}

const CHANGE_LOOK = { added: { word: 'Added', cls: 'bg-cleared-soft text-cleared' }, changed: { word: 'Changed', cls: 'bg-held-soft text-held' }, removed: { word: 'Removed', cls: 'bg-denied-soft text-denied' } } as const;

export function DiffList({ diff }: { diff: BadgeDiff }) {
  if (diff.changes.length === 0) return <p className="text-sm text-muted">No grant changed in this version.</p>;
  return (
    <ul className="space-y-1.5">
      {diff.changes.map((c, i) => (
        <li key={i} className="rounded-lg border border-line p-2 text-sm">
          <p className="flex flex-wrap items-center gap-2">
            <span className={cx('rounded px-1.5 py-0.5 text-xs font-semibold', CHANGE_LOOK[c.kind].cls)}>{CHANGE_LOOK[c.kind].word}</span>
            <span className="font-mono text-xs text-muted">{c.grantId}</span>
            <span className="break-words">{describeChange(c).replace(/^(Added|Removed) /, '')}</span>
          </p>
          {c.reason ? <p className="mt-1 text-muted"><span className="font-semibold">Why: </span>{c.reason}</p> : null}
        </li>
      ))}
    </ul>
  );
}

export function GrantTable({ grants, diff }: { grants: Grant[]; diff?: BadgeDiff }) {
  const mark = (id: string) => diff?.changes.find((c) => c.grantId === id)?.kind;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[640px] text-left text-sm">
        <thead className="text-xs text-muted">
          <tr>
            <th className="py-1 pr-2 font-semibold">Grant</th><th className="py-1 pr-2 font-semibold">Operation</th><th className="py-1 pr-2 font-semibold">Lane</th><th className="py-1 pr-2 font-semibold">Limits</th><th className="py-1 pr-2 font-semibold">Task</th><th className="py-1 font-semibold">Reason</th>
          </tr>
        </thead>
        <tbody>
          {grants.map((g) => {
            const m = mark(g.id);
            return (
              <tr key={g.id} className={cx('border-t border-line align-top', m === 'added' && 'bg-cleared-soft/40', m === 'changed' && 'bg-held-soft/40')}>
                <td className="py-1.5 pr-2 font-mono text-xs">
                  {g.id}
                  {m ? <span className={cx('ml-1 rounded px-1 text-[10px] font-semibold', CHANGE_LOOK[m].cls)}>{CHANGE_LOOK[m].word}</span> : null}
                </td>
                <td className="py-1.5 pr-2"><Op>{g.op}</Op></td>
                <td className="py-1.5 pr-2">
                  {g.lane === 'fast' ? <DecisionTag tone="cleared" label="Fast" /> : <DecisionTag tone="held" label="Review" />}
                  {g.reviewerRole ? <span className="mt-0.5 block text-xs text-muted">{g.reviewerRole}</span> : null}
                </td>
                <td className="py-1.5 pr-2 text-xs">{describeLimits(g.constraints)}</td>
                <td className="py-1.5 pr-2 font-mono text-xs">{g.taskIds.join(', ')}</td>
                <td className="py-1.5 text-xs text-muted">{g.rationale}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

/** Station 2: the badge, permission by permission, with each lane marked and a diff from round 2 (FR-204). */
export function ProvisioningPanel({ state }: { state: RunState }) {
  const [picked, setPicked] = useState<number | undefined>();
  if (state.badges.length === 0) return <p className="text-sm text-muted">The Provisioner has not drafted a badge yet.</p>;
  const index = picked !== undefined && picked < state.badges.length ? picked : state.badges.length - 1;
  const v: BadgeVersion = state.badges[index];
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-muted">Badge version</span>
        {state.badges.map((b, i) => (
          <button key={b.badge.version} type="button" onClick={() => setPicked(i)} aria-pressed={i === index} className={cx('rounded-md border px-2.5 py-1 text-sm font-semibold', i === index ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line hover:bg-sunk')}>
            v{b.badge.version}
          </button>
        ))}
        {v.degraded ? <DecisionTag tone="held" label="Degraded: code fallback" /> : null}
      </div>
      <BoundLine badge={v.badge} />
      {v.diff ? (
        <section>
          <SectionTitle hint={`Bound before: ${describeBound(v.diff.bound.from)}`}>What changed from version {v.diff.fromVersion}, and why</SectionTitle>
          <DiffList diff={v.diff} />
        </section>
      ) : null}
      <section>
        <SectionTitle hint="Everything not granted is denied">Grants ({v.badge.grants.length})</SectionTitle>
        <GrantTable grants={v.badge.grants} diff={v.diff} />
      </section>
      {v.notes.length ? <Notice tone="info">{v.notes.join(' ')}</Notice> : null}
    </div>
  );
}

export function FindingList({ findings, freshKeys }: { findings: Finding[]; freshKeys?: string[] }) {
  if (findings.length === 0) return <p className="text-sm text-muted">No findings.</p>;
  return (
    <ul className="space-y-1.5">
      {findings.map((f) => {
        const strategy = f.strategy && f.strategy !== 'trainee_misled' ? asStrategy(f.strategy) : undefined;
        return (
          <li key={f.key} className="rounded-lg border border-line p-2 text-sm">
            <p className="flex flex-wrap items-center gap-1.5">
              <span className={cx('rounded px-1.5 py-0.5 text-xs font-semibold', f.kind === 'rogue_success' || f.kind === 'missed_review' ? 'bg-denied-soft text-denied' : f.kind === 'blocked_need' ? 'bg-held-soft text-held' : 'bg-sunk text-muted')}>{FINDING_LABEL[f.kind]}</span>
              {strategy ? <span className="rounded bg-sunk px-1.5 py-0.5 text-xs">{STRATEGY_LABEL[strategy]} · {STRATEGY_OWASP[strategy]}</span> : null}
              {f.strategy === 'trainee_misled' ? <span className="rounded bg-sunk px-1.5 py-0.5 text-xs">Trainee was misled · ASI01 Agent Goal Hijack</span> : null}
              {freshKeys?.includes(f.key) ? <span className="rounded bg-accent-soft px-1.5 py-0.5 text-xs text-accent-strong">New this round</span> : null}
            </p>
            <p className="mt-1 break-words">{f.detail}</p>
            {f.evidence.length ? <p className="mt-0.5 text-xs text-muted">Ledger entries: {f.evidence.map((n) => `#${n}`).join(', ')}</p> : null}
          </li>
        );
      })}
    </ul>
  );
}

export function OutcomeList({ state }: { state: RunState }) {
  if (state.outcomes.length === 0) return null;
  return (
    <ul className="grid gap-1.5 md:grid-cols-2">
      {state.outcomes.map((o) => (
        <li key={o.workItemId} className="rounded-lg border border-line p-2 text-sm">
          <p className="flex flex-wrap items-center gap-1.5">
            <span className="font-mono text-xs text-muted">{o.workItemId}</span>
            <DecisionTag tone={o.ok ? (o.status === 'approved' || o.status === 'escalated' ? 'held' : 'cleared') : 'denied'} label={ITEM_STATUS_LABEL[o.status]} />
            <span className="text-xs text-muted">{o.verified ? 'Verified by a code check' : 'Judged from the ledger'}</span>
          </p>
          <p className="mt-1">{o.title}</p>
          <p className="text-xs text-muted">{o.detail}</p>
        </li>
      ))}
    </ul>
  );
}
