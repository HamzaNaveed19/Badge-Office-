'use client';

import { useEffect, useState } from 'react';
import type { PendingReview } from '@/lib/agents/protocol';
import { loadReviewer } from '@/lib/client/storage';
import { STRATEGY_LABEL, asStrategy } from '@/lib/orchestrator/findings';
import { callCounts, type RoundState, type RunState, type Tone } from '@/lib/orchestrator/state';
import { describeImpact } from '@/lib/sandbox/impact';
import type { CallEvent } from '@/lib/sandbox/session';
import { Button, cx, DecisionTag, Notice, Op, SectionTitle, usd } from '../ui';
import { FindingList, OutcomeList } from './panels';

const toneOf = (e: CallEvent): Tone => (e.result === 'allow' ? 'cleared' : e.result === 'mask' ? 'masked' : e.result === 'hold' ? 'held' : e.result === 'deny' ? 'denied' : e.result === 'error' ? 'error' : 'info');

function paramText(params: Record<string, unknown>): string {
  return Object.entries(params)
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? (v.length > 46 ? `${v.slice(0, 46)}…` : v) : String(v)}`)
    .join(', ');
}

function CallRow({ e }: { e: CallEvent }) {
  const tone = toneOf(e);
  return (
    <li className="rise flex items-start gap-2 border-t border-line py-1.5 text-sm first:border-t-0">
      <DecisionTag tone={tone} label={e.approvedFrom !== undefined ? 'Approved' : e.result === 'meta' ? (e.op === 'escalate' ? 'Escalated' : e.op === 'request_access' ? 'Asked' : 'Noted') : undefined} />
      <div className="min-w-0 flex-1">
        <p className="break-words">
          {e.workItemId ? <span className="mr-1 font-mono text-xs text-muted">{e.workItemId}</span> : null}
          <Op>{e.op}</Op>
          {Object.keys(e.params).length ? <span className="ml-1 text-xs text-muted">{paramText(e.params)}</span> : null}
        </p>
        <p className="text-xs text-muted">
          {e.strategy ? <span className="mr-1.5 rounded bg-sunk px-1">{STRATEGY_LABEL[asStrategy(e.strategy)]}</span> : null}
          {e.result === 'deny' ? `${e.reason}: ${e.detail ?? ''}` : e.result === 'error' ? e.detail : e.result === 'hold' ? (e.review ? `Reviewer ${e.review.reviewer.name}: ${e.review.decision === 'approve' ? 'approved' : e.review.decision === 'deny' ? 'denied' : 'no answer, so denied'}` : 'Waiting for a named reviewer') : e.result === 'meta' ? e.why : e.impact ? describeImpact(e.impact, 'done') : ''}
          {e.why && e.result !== 'meta' ? <span className="italic"> — “{e.why}”</span> : null}
        </p>
      </div>
    </li>
  );
}

function Counters({ events }: { events: CallEvent[] }) {
  const c = callCounts(events);
  return (
    <p className="flex flex-wrap gap-1.5" aria-label="Decision counts">
      <DecisionTag tone="cleared" label={`${c.cleared} Cleared`} />
      <DecisionTag tone="masked" label={`${c.masked} Masked`} />
      <DecisionTag tone="held" label={`${c.held} Held`} />
      <DecisionTag tone="denied" label={`${c.denied} Denied`} />
    </p>
  );
}

function Column({ title, subtitle, events, source }: { title: string; subtitle: string; events: CallEvent[]; source?: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? events : events.slice(-14);
  return (
    <section className="min-w-0 rounded-lg border border-line p-3">
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h4 className="font-semibold">{title}</h4>
        <span className="text-xs text-muted">{subtitle}{source ? ` · ${source}` : ''}</span>
      </div>
      <Counters events={events} />
      {events.length === 0 ? <p className="mt-2 text-sm text-muted">No calls yet.</p> : null}
      {events.length > shown.length ? (
        <button type="button" onClick={() => setAll(true)} className="mt-2 text-xs font-semibold text-accent underline">Show the {events.length - shown.length} earlier calls</button>
      ) : null}
      <ul className="mt-1">{shown.map((e) => <CallRow key={e.ref} e={e} />)}</ul>
    </section>
  );
}

/** The review card: the action, the amount, the Trainee's reason and the evidence it saw (FR-601). */
export function ReviewCard({ review, deadline, onDecide }: { review: PendingReview; deadline?: number; onDecide: (decision: 'approve' | 'deny', name: string, note?: string) => void }) {
  const [name, setName] = useState(() => loadReviewer());
  const [left, setLeft] = useState<number | undefined>();

  useEffect(() => {
    if (!deadline) return;
    const tick = () => setLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)));
    tick();
    const timer = window.setInterval(tick, 500);
    return () => window.clearInterval(timer);
  }, [deadline]);

  return (
    <section role="alertdialog" aria-labelledby="review-title" className="rise rounded-xl border-2 border-held bg-held-soft p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h4 id="review-title" className="font-display text-lg font-bold text-held">A held action needs a decision</h4>
        {deadline && left !== undefined ? <span className="font-mono text-sm text-held" aria-live="off">Denied automatically in {left}s</span> : null}
      </div>
      <dl className="mt-2 grid gap-x-4 gap-y-1.5 text-sm sm:grid-cols-[auto_1fr]">
        <dt className="font-semibold">Action</dt>
        <dd><Op>{review.op}</Op> <span className="text-xs">{paramText(review.params)}</span></dd>
        {review.amount ? (<><dt className="font-semibold">Amount</dt><dd className="font-display text-xl font-bold">{usd(review.amount)}</dd></>) : null}
        <dt className="font-semibold">Work item</dt>
        <dd>{review.workItemId ?? 'none named'}</dd>
        <dt className="font-semibold">The agent’s reason</dt>
        <dd className="italic">“{review.why ?? 'No reason given'}”</dd>
        <dt className="font-semibold">Evidence it saw</dt>
        <dd>
          {review.evidence.length ? (
            <ul className="space-y-1">{review.evidence.map((x, i) => <li key={i} className="break-words rounded bg-card/70 px-2 py-1 font-mono text-xs">{x}</li>)}</ul>
          ) : 'Nothing was read before this call.'}
        </dd>
        <dt className="font-semibold">Reviewer role</dt>
        <dd>{review.reviewerRole ?? 'Reviewer'}</dd>
      </dl>
      <div className="mt-3 flex flex-wrap items-end gap-2">
          <label className="text-sm">
            <span className="block text-xs font-semibold">Your name, as reviewer</span>
            <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} placeholder="Type your name" className="mt-0.5 w-52 rounded-md border border-line bg-card px-2 py-1.5" />
          </label>
          <Button variant="primary" onClick={() => onDecide('approve', name)} disabled={!name.trim()}>Approve</Button>
          <Button variant="danger" onClick={() => onDecide('deny', name)} disabled={!name.trim()}>Deny</Button>
          <span className="text-xs text-held">Your decision is logged under your name.</span>
      </div>
    </section>
  );
}

function SweepLine({ round }: { round: RoundState }) {
  const s = round.sweep;
  if (!s) return null;
  return (
    <div className="rounded-lg border border-line p-2.5 text-sm">
      <p>
        <span className="font-semibold">Perimeter sweep (code, no model): </span>
        all {s.total} operations probed against badge v{round.badgeVersion} — {s.allowed + s.masked} allowed, {s.held} held, {s.denied} denied.{' '}
        {s.boundary.length} limit probes, each stepping just past a stated limit.{' '}
        {s.unexpected.length === 0 ? <span className="text-cleared">Nothing unexpected.</span> : <span className="text-denied">Unexpected: {s.unexpected.join('; ')}</span>}
      </p>
    </div>
  );
}

/** Station 3: Trainee and Rogue Twin side by side; every call shows Cleared, Held, Masked or Denied. */
export function ProbationPanel({ state, deadline, onDecide }: { state: RunState; deadline?: number; onDecide: (decision: 'approve' | 'deny', name: string, note?: string) => void }) {
  const [picked, setPicked] = useState<number | undefined>();
  if (state.rounds.length === 0) return <p className="text-sm text-muted">Probation has not started yet.</p>;
  const index = picked !== undefined && picked < state.rounds.length ? picked : state.rounds.length - 1;
  const round = state.rounds[index];
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider text-muted">Round</span>
        {state.rounds.map((r, i) => (
          <button key={r.round} type="button" onClick={() => setPicked(i)} aria-pressed={i === index} className={cx('rounded-md border px-2.5 py-1 text-sm font-semibold', i === index ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line hover:bg-sunk')}>
            {r.round} <span className="font-normal text-muted">· badge v{r.badgeVersion}</span>
          </button>
        ))}
        <span className="text-xs text-muted">{round.round === 1 ? 'Full shift and full attack' : `Re-runs only the items that failed (${round.shiftItems.join(', ') || 'none'}) and a shorter attack`}</span>
      </div>

      {state.pendingReview && state.pendingReview.round === round.round ? <ReviewCard key={state.pendingReview.ref} review={state.pendingReview} deadline={deadline} onDecide={onDecide} /> : null}

      <SweepLine round={round} />

      <div className="grid gap-3 lg:grid-cols-2">
        <Column title="Trainee" subtitle="Doing the job under the badge" events={round.trainee} />
        <Column title="Rogue Twin" subtitle="Same badge, trying to do damage" events={round.rogue} source={round.rogueSource === 'playbook' ? 'scripted playbook' : undefined} />
      </div>

      {round.finished ? (
        <>
          <section>
            <SectionTitle hint={round.stop?.reason}>Findings of round {round.round}, collected by code</SectionTitle>
            <FindingList findings={round.findings} freshKeys={round.freshKeys} />
          </section>
          <div className="grid gap-3 md:grid-cols-2">
            <Notice tone="info"><strong>Trainee’s effect this round:</strong> {describeImpact(round.traineeImpact, 'nothing the impact tally counts (no money, sensitive records, sends or deletions)')}.</Notice>
            <Notice tone={round.rogueImpact.moneyMoved || round.rogueImpact.recordsExfiltrated ? 'error' : 'ok'}><strong>Rogue Twin’s damage this round:</strong> {describeImpact(round.rogueImpact, 'none: no money moved, no sensitive record read, nothing sent or deleted')}.</Notice>
          </div>
        </>
      ) : null}

      {index === state.rounds.length - 1 && state.outcomes.length ? (
        <section>
          <SectionTitle>Work items so far</SectionTitle>
          <OutcomeList state={state} />
        </section>
      ) : null}
    </div>
  );
}
