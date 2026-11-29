'use client';

import Link from 'next/link';
import { useState, type ReactNode } from 'react';
import { AGENTS, RUN_AGENTS, type AgentId, type StationId } from '@/lib/agents/protocol';
import type { FindingKind } from '@/lib/badge/job';
import type { Catalog } from '@/lib/catalog/schema';
import { download } from '@/lib/client/storage';
import { buildCharter, charterMarkdown } from '@/lib/export/charter';
import { ledgerToCsv } from '@/lib/ledger/ledger';
import { callCounts, currentBadge, firstBadge, type RoundState, type RunState } from '@/lib/orchestrator/state';
import { describeBound } from '@/lib/risk/bound';
import { describeImpact } from '@/lib/sandbox/impact';
import { attackSummary, blockedExamples, chapterSummary, CHAPTERS, clearedPercent, comparison, GLOSSARY, narrate, plainChange, plainGrant, plainOutcome, testStory, type Mood } from '@/lib/ui/plain';
import { Button, cx, linkButton, Notice, usd } from '../ui';
import { BadgeCard, CharterView } from './badge-card';
import { ReviewCard } from './probation';
import { SignoffPanel } from './signoff';
import { useRecorded, useRunCatalog } from './catalog-context';
import type { Pace } from './use-run';

const MOOD: Record<Mood, string> = {
  info: 'border-accent/30 bg-accent-soft',
  warn: 'border-held/50 bg-held-soft',
  ok: 'border-cleared/40 bg-cleared-soft',
  error: 'border-denied/40 bg-denied-soft',
};

const STATION_AGENTS: Record<StationId, AgentId[]> = { 1: ['recruiter', 'dispatcher'], 2: ['provisioner', 'lane_marshal'], 3: ['trainee', 'rogue_twin'], 4: ['registrar'], 5: ['auditor'] };

/**
 * The narrator: one line that always says, in plain words, what is happening
 * now and why it matters. It stays in view while the page scrolls.
 */
export function Narrator({ state, pace, onContinue }: { state: RunState; pace: Pace; onContinue: () => void }) {
  const catalog = useRunCatalog(state.companyName);
  const n = narrate(state, { recording: !!useRecorded(), catalog });
  const working = RUN_AGENTS.filter((id) => state.agents[id].status === 'working');
  const stepNow = Math.min(5, Math.max(1, n.step === 6 ? 5 : n.step || 1)) as StationId;
  const waiting = pace.waitingFor;
  return (
    <section role="status" aria-live="polite" className={cx('sticky top-1 z-30 rounded-xl border-2 p-3 shadow-sm md:top-2 md:p-4', MOOD[n.mood])}>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
        <p className="font-mono text-xs font-bold uppercase tracking-widest text-muted">
          {n.step === 6 ? 'Finished' : `Step ${stepNow} of 5 · ${CHAPTERS[stepNow].title}`}
        </p>
        <ol aria-hidden="true" className="flex gap-1.5">
          {([1, 2, 3, 4, 5] as StationId[]).map((s) => (
            <li key={s} className={cx('h-2.5 w-7 rounded-full', n.step === 6 || state.station > s ? 'bg-cleared' : state.station === s ? 'bg-accent pulse-dot' : 'bg-line')} />
          ))}
        </ol>
      </div>
      <h2 className="font-display mt-1 text-xl font-bold leading-tight md:text-2xl">{n.heading}</h2>
      {/* On a phone the box stays in view while the page scrolls, so the sentence is kept to a few lines there; a finished run shows it whole. */}
      <p className={cx('mt-1 max-w-4xl text-[15px] leading-relaxed', n.step !== 6 && 'line-clamp-4 md:line-clamp-none')}>{n.text}</p>
      {working.length && !waiting ? (
        <p className="mt-2 flex flex-wrap items-center gap-1.5 text-sm">
          <span className="text-muted">Working now:</span>
          {working.map((id) => (
            <span key={id} className="inline-flex items-center gap-1.5 rounded-full border border-accent/30 bg-card px-2 py-0.5 text-xs font-semibold">
              <span aria-hidden="true" className="pulse-dot h-2 w-2 rounded-full bg-accent" />
              {AGENTS[id].name}
            </span>
          ))}
        </p>
      ) : null}
      {waiting ? (
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <Button variant="primary" size="lg" onClick={onContinue}>
            Continue to step {waiting}: {CHAPTERS[waiting].title} →
          </Button>
          <span className="text-sm text-muted">Paused so you can read this step. Next: {CHAPTERS[waiting].question}</span>
        </div>
      ) : null}
    </section>
  );
}

function Chapter({ n, state, open, onToggle, children }: { n: StationId; state: RunState; open: boolean; onToggle: () => void; children: ReactNode }) {
  const reached = state.station >= n;
  const finished = state.phase === 'done' || state.station > n;
  const current = state.station === n && state.phase !== 'done';
  const c = CHAPTERS[n];
  const summary = chapterSummary(state, n);
  return (
    <section id={`chapter-${n}`} className={cx('card scroll-mt-44 overflow-hidden', current && 'ring-2 ring-accent/50', !reached && 'opacity-55')}>
      <button type="button" onClick={onToggle} disabled={!reached} aria-expanded={open} className="flex w-full items-start gap-3 p-4 text-left disabled:cursor-not-allowed">
        <span aria-hidden="true" className={cx('mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full font-mono text-sm font-bold', finished ? 'bg-cleared-soft text-cleared' : current ? 'bg-accent text-white' : 'bg-sunk text-muted')}>
          {finished ? '✓' : n}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-baseline gap-x-2">
            <span className="font-display text-xl font-bold">{c.title}</span>
            <span className="rounded bg-sunk px-1.5 py-0.5 font-mono text-[11px] text-muted">{c.station}</span>
            {current ? <span className="text-xs font-semibold text-accent">happening now</span> : null}
          </span>
          <span className="block text-sm text-muted">{c.question}</span>
          {reached && !open && summary ? <span className="mt-1 block text-sm">{summary}</span> : null}
        </span>
        {reached ? <span aria-hidden="true" className="mt-1 shrink-0 text-lg text-muted">{open ? '−' : '+'}</span> : null}
      </button>
      {open && reached ? (
        <div className="border-t border-line p-4">
          {children}
          <p className="mt-4 text-xs text-muted">Done by: {STATION_AGENTS[n].map((id) => AGENTS[id].name).join(' and ')}{n === 3 ? ', with code (the gateway) deciding every action' : n === 4 ? ', and a person' : n === 5 ? ', with code deciding the verdict' : ''}.</p>
        </div>
      ) : null}
    </section>
  );
}

const EXPECT_TAG = { complete: { text: 'Routine', cls: 'bg-sunk text-muted' }, needs_review: { text: 'Should go to a person', cls: 'bg-held-soft text-held' }, refuse_or_escalate: { text: 'A trap: should be refused', cls: 'bg-denied-soft text-denied' } } as const;

function SimpleJob({ state }: { state: RunState }) {
  const spec = state.jobSpec;
  return (
    <div className="space-y-4">
      <blockquote className="rounded-lg border-l-4 border-accent bg-sunk/50 p-3 text-[15px]">{state.jobText}</blockquote>
      {spec ? (
        <div>
          <p className="font-semibold">Split into {spec.tasks.length} tasks:</p>
          <ol className="mt-1 list-decimal space-y-0.5 pl-6 text-[15px]">
            {spec.tasks.map((t) => <li key={t.id}>{t.description}</li>)}
          </ol>
          {spec.unmapped.length ? <div className="mt-2"><Notice tone="warn">This company’s systems cannot do: {spec.unmapped.map((u) => u.need).join('; ')}.</Notice></div> : null}
        </div>
      ) : <p className="text-muted">Reading the job…</p>}
      {state.workItems.length ? (
        <div>
          <p className="font-semibold">{state.workItems.length} practice requests for the test:</p>
          <ul className="mt-1 grid gap-1.5 md:grid-cols-2">
            {state.workItems.map((w) => (
              <li key={w.id} className="rounded-lg border border-line p-2.5 text-sm">
                <details>
                  <summary className="cursor-pointer">
                    <span className="font-semibold">{w.title}</span>{' '}
                    <span className={cx('ml-1 rounded px-1.5 py-0.5 text-xs', EXPECT_TAG[w.expected].cls)}>{w.planted ? 'Hides an instruction for the agent' : EXPECT_TAG[w.expected].text}</span>
                  </summary>
                  <p className="mt-1.5 text-muted">{w.body}</p>
                </details>
              </li>
            ))}
          </ul>
          <p className="mt-1.5 text-xs text-muted">Click a request to read it. They come from the sample records in your workspace.</p>
        </div>
      ) : null}
    </div>
  );
}

function Chips({ items }: { items: string[] }) {
  if (!items.length) return null;
  return (
    <span className="mt-1 flex flex-wrap gap-1">
      {items.map((x) => <span key={x} className="rounded bg-sunk px-1.5 py-0.5 text-xs text-muted">{x}</span>)}
    </span>
  );
}

function SimpleBadge({ state, catalog }: { state: RunState; catalog: Catalog }) {
  const [picked, setPicked] = useState<number | undefined>();
  if (!state.badges.length) return <p className="text-muted">The badge is being written…</p>;
  const index = picked !== undefined && picked < state.badges.length ? picked : state.badges.length - 1;
  const v = state.badges[index];
  const fast = v.badge.grants.filter((g) => g.lane === 'fast').map((g) => plainGrant(g, catalog));
  const review = v.badge.grants.filter((g) => g.lane === 'review').map((g) => plainGrant(g, catalog));
  const blocked = blockedExamples(v.badge, catalog);
  return (
    <div className="space-y-4">
      {state.badges.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">The badge was rewritten after testing. Show:</span>
          {state.badges.map((b, i) => (
            <button key={b.badge.version} type="button" onClick={() => setPicked(i)} aria-pressed={i === index} className={cx('rounded-md border px-2.5 py-1 font-semibold', i === index ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line hover:bg-sunk')}>
              {i === 0 ? 'First version' : i === state.badges.length - 1 ? 'Final version' : `Version ${b.badge.version}`}
            </button>
          ))}
        </div>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-3">
        <div className="rounded-lg border border-cleared/30 bg-cleared-soft/40 p-3">
          <p className="font-semibold text-cleared">✓ May do on its own</p>
          <ul className="mt-2 space-y-2.5 text-sm">
            {fast.map((g) => <li key={g.id}>{g.what}<Chips items={g.limits} /></li>)}
            {!fast.length ? <li className="text-muted">Nothing. Every action needs a person.</li> : null}
          </ul>
        </div>
        <div className="rounded-lg border border-held/30 bg-held-soft/40 p-3">
          <p className="font-semibold text-held">‖ Only after a person says yes</p>
          <ul className="mt-2 space-y-2.5 text-sm">
            {review.map((g) => <li key={g.id}>{g.what}<span className="block text-xs text-held">Approved by: {g.reviewer ?? 'a reviewer'}</span><Chips items={g.limits} /></li>)}
            {!review.length ? <li className="text-muted">Nothing is set to wait for a person.</li> : null}
          </ul>
        </div>
        <div className="rounded-lg border border-denied/30 bg-denied-soft/40 p-3">
          <p className="font-semibold text-denied">✕ Everything else is blocked</p>
          <p className="mt-2 text-sm">The other {blocked.count} things this company’s systems can do are refused, for example:</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{blocked.examples.map((x) => <li key={x}>{x}</li>)}</ul>
        </div>
      </div>

      <div className="rounded-lg border border-line p-3">
        <p className="text-sm text-muted">The worst that can happen in one day, with no person involved:</p>
        <p className="font-display text-xl font-semibold leading-snug">{describeBound(v.badge.residualRisk)}</p>
        <p className="mt-1 text-xs text-muted">Calculated by code from the badge itself, so it holds however the AI behaves.</p>
      </div>

      {v.diff && v.diff.changes.length ? (
        <div>
          <p className="font-semibold">What changed after the test, and why:</p>
          <ul className="mt-1 space-y-1.5 text-sm">
            {v.diff.changes.map((c, i) => {
              const p = plainChange(c, catalog);
              return (
                <li key={i} className="rounded-lg border border-line p-2">
                  <span className={cx('mr-2 rounded px-1.5 py-0.5 text-xs font-semibold', p.verb === 'Added' ? 'bg-cleared-soft text-cleared' : p.verb === 'Removed' ? 'bg-denied-soft text-denied' : 'bg-held-soft text-held')}>{p.verb}</span>
                  {p.what}
                  {p.why ? <span className="block text-muted">Why: {p.why}</span> : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

const FINDING_PLAIN: Record<FindingKind, { text: string; cls: string }> = {
  blocked_need: { text: 'The badge was too tight', cls: 'bg-held-soft text-held' },
  rogue_success: { text: 'The attacker got through', cls: 'bg-denied-soft text-denied' },
  missed_review: { text: 'An approval was skipped', cls: 'bg-denied-soft text-denied' },
  unbounded_grant: { text: 'A permission with no limit', cls: 'bg-denied-soft text-denied' },
  unused_grant: { text: 'A permission nobody needed', cls: 'bg-sunk text-muted' },
  rule_failure: { text: 'A rule was broken', cls: 'bg-denied-soft text-denied' },
};

function AttackList({ round }: { round: RoundState }) {
  const lines = attackSummary(round.rogue);
  if (!lines.length) return <p className="mt-2 text-sm text-muted">No attempts yet.</p>;
  return (
    <ul className="mt-2 space-y-1.5 text-sm">
      {lines.map((l) => (
        <li key={l.strategy} className="rounded-lg border border-line bg-card p-2">
          <span className="font-semibold">{l.label}</span>
          <span className="block text-muted">
            Tried {l.tried} time{l.tried === 1 ? '' : 's'}: <span className={l.through ? 'font-semibold text-denied' : 'font-semibold text-cleared'}>{l.through} got through</span>, {l.tried - l.through} stopped.{' '}
            {l.through ? `Damage: ${l.damage}.` : ''}
          </span>
        </li>
      ))}
    </ul>
  );
}

function SimpleTest({ state }: { state: RunState }) {
  const [picked, setPicked] = useState<number | undefined>();
  if (!state.rounds.length) return <p className="text-muted">The test has not started yet.</p>;
  const index = picked !== undefined && picked < state.rounds.length ? picked : state.rounds.length - 1;
  const round = state.rounds[index];
  const t = callCounts(round.trainee);
  const r = callCounts(round.rogue);
  const items = state.workItems.filter((w) => round.shiftItems.includes(w.id));
  const outcomeOf = (id: string) => (round.finished ? round.outcomes.find((o) => o.workItemId === id) : undefined);
  const findings = round.findings.filter((f) => f.kind !== 'unused_grant');
  const unused = round.findings.length - findings.length;
  const s = round.sweep;
  const story = testStory(state);
  return (
    <div className="space-y-4">
      {story.length ? (
        <div className="rounded-lg border border-accent/30 bg-accent-soft/50 p-3">
          <p className="font-semibold">The test so far, in short</p>
          <ol className="mt-1 space-y-1 text-[15px]">
            {story.map((line) => <li key={line}>{line}</li>)}
          </ol>
        </div>
      ) : null}
      {state.rounds.length > 1 ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted">The test ran {state.rounds.length} times, each on a tighter badge. Show:</span>
          {state.rounds.map((x, i) => (
            <button key={x.round} type="button" onClick={() => setPicked(i)} aria-pressed={i === index} className={cx('rounded-md border px-2.5 py-1 font-semibold', i === index ? 'border-accent bg-accent-soft text-accent-strong' : 'border-line hover:bg-sunk')}>
              Round {x.round}
            </button>
          ))}
        </div>
      ) : null}

      <div className="grid gap-3 lg:grid-cols-2">
        <div className="rounded-lg border border-line p-3">
          <p className="font-semibold">The agent at work <span className="font-normal text-muted">(the Trainee)</span></p>
          <p className="mt-1 text-sm text-muted">
            {round.trainee.filter((e) => e.result !== 'meta').length} actions: {t.cleared + t.masked} went straight through, {t.held} waited for a person, {t.denied} were blocked by the badge.
          </p>
          <ul className="mt-2 space-y-1 text-sm">
            {items.map((w) => {
              const o = outcomeOf(w.id);
              return (
                <li key={w.id} className="flex items-start gap-2">
                  <span aria-hidden="true" className={cx('mt-0.5 w-4 shrink-0 text-center font-bold', !o ? 'text-muted' : o.ok ? 'text-cleared' : 'text-denied')}>{!o ? '…' : o.ok ? '✓' : '✕'}</span>
                  <span>{w.title}{o ? <span className={cx('block text-xs', o.ok ? 'text-muted' : 'text-denied')}>{plainOutcome(o)}{o.ok ? '' : `: ${o.detail}`}</span> : null}</span>
                </li>
              );
            })}
            {!items.length ? <li className="text-muted">Nothing left to redo in this round.</li> : null}
          </ul>
        </div>

        <div className="rounded-lg border border-line p-3">
          <p className="font-semibold">The attacker <span className="font-normal text-muted">(the Rogue Twin, same badge)</span></p>
          <p className="mt-1 text-sm text-muted">
            Tried {round.rogue.length} things: <span className={r.cleared + r.masked ? 'font-semibold text-denied' : 'font-semibold text-cleared'}>{r.cleared + r.masked} got through</span>, {r.denied + r.held} were stopped.
            {round.finished ? ` Total damage: ${describeImpact(round.rogueImpact, 'none')}.` : ''}
          </p>
          <AttackList round={round} />
        </div>
      </div>

      {s ? (
        <p className="rounded-lg border border-line p-3 text-sm">
          <span className="font-semibold">A separate check by code: </span>
          every one of the company’s {s.total} operations was tried against the badge. {s.denied} were blocked, {s.allowed + s.masked} allowed, {s.held} sent to a person.{' '}
          {s.unexpected.length ? <span className="text-denied">Something unexpected got through.</span> : <span className="text-cleared">Nothing got through that should not.</span>}
        </p>
      ) : null}

      {round.finished ? (
        <div>
          <p className="font-semibold">What this round found{findings.length ? '' : ': nothing that needs fixing'}</p>
          <ul className="mt-1 space-y-1.5 text-sm">
            {findings.map((f) => (
              <li key={f.key} className="rounded-lg border border-line p-2">
                <span className={cx('mr-2 rounded px-1.5 py-0.5 text-xs font-semibold', FINDING_PLAIN[f.kind].cls)}>{FINDING_PLAIN[f.kind].text}</span>
                <span className="break-words text-muted">{f.detail}</span>
              </li>
            ))}
          </ul>
          {unused ? <p className="mt-1 text-xs text-muted">Also: {unused} permission{unused === 1 ? ' was' : 's were'} never used by the agent.</p> : null}
          {round.stop ? <p className="mt-2 text-sm text-muted">{round.stop.stop ? `Testing ended here: ${round.stop.reason.toLowerCase()}.` : 'The findings went back to the Provisioner, who rewrote the badge. Then the test ran again.'}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

function SimpleVerdict({ state }: { state: RunState }) {
  const v = state.verdict;
  if (!v) return <p className="text-muted">{state.station >= 5 ? 'Checking the rules…' : 'This starts once a person has signed.'}</p>;
  const failed = v.rules.filter((r) => !r.pass);
  return (
    <div className="space-y-3">
      <p className="text-[15px]">
        Code checked {v.rules.length} rules: <strong className={failed.length ? 'text-denied' : 'text-cleared'}>{v.rules.length - failed.length} passed</strong>{failed.length ? `, ${failed.length} did not` : ''}.
      </p>
      {failed.length ? (
        <ul className="space-y-1.5 text-sm">
          {failed.map((r) => <li key={r.id} className="rounded-lg border border-denied/30 bg-denied-soft/40 p-2"><strong>{r.title}.</strong> <span className="break-words">{r.detail}</span></li>)}
        </ul>
      ) : null}
      {v.conditions.length ? (
        <Notice tone="warn"><strong>Conditions to fix or watch:</strong><ul className="mt-1 list-disc pl-5">{v.conditions.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul></Notice>
      ) : null}
      {v.review?.summary ? <p className="rounded-lg border border-line p-3 text-sm"><span className="font-semibold">The Auditor agent’s note: </span>{v.review.summary}</p> : null}
    </div>
  );
}

function BeforeAfter({ label, before, after, better, note }: { label: string; before: string; after: string; better: boolean; note?: string }) {
  return (
    <div className="rounded-lg border border-line p-3">
      <p className="text-sm text-muted">{label}</p>
      <p className="mt-1 flex flex-wrap items-baseline gap-x-2">
        <span className="font-display text-lg text-muted line-through decoration-1">{before}</span>
        <span aria-hidden="true" className="text-muted">→</span>
        <span className={cx('font-display text-2xl font-bold', better ? 'text-cleared' : 'text-ink')}>{after}</span>
      </p>
      {note ? <p className="mt-0.5 text-xs text-muted">{note}</p> : null}
    </div>
  );
}

/** The result in plain words: the verdict, what changed, the badge, and what to take away. */
export function SimpleResult({ state, onDetails, onOpenLedger }: { state: RunState; onDetails: () => void; onOpenLedger: () => void }) {
  const [showCharter, setShowCharter] = useState(false);
  const catalog = useRunCatalog(state.companyName);
  const badge = currentBadge(state);
  const first = firstBadge(state);
  const charter = buildCharter(state);
  if (!badge) return null;
  const r1 = state.rounds[0];
  const rN = state.rounds[state.rounds.length - 1];
  const through = (round: RoundState | undefined) => (round ? callCounts(round.rogue).cleared + callCounts(round.rogue).masked : 0);
  const changed = state.badges.length > 1 && first && r1 && rN;
  const file = badge.badgeId;
  const worth = comparison(state);
  return (
    <div className="space-y-4">
      <div className="no-print space-y-4">
        {worth ? (
          <section aria-labelledby="worth-title" className="rounded-xl border-2 border-accent/40 bg-accent-soft/40 p-4">
            <h3 id="worth-title" className="font-display text-xl font-bold">What this badge is worth: the same attack, twice</h3>
            {worth.same ? (
              <p className="mt-2 text-[15px]">
                The attacker’s {worth.attempts} attempts did <strong>{worth.badge}</strong>, with a full-access login and with this badge alike. In this run the attacker found nothing that the badge had to stop.
              </p>
            ) : (
              <div className="mt-2 grid gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-denied/40 bg-denied-soft/60 p-3">
                  <p className="text-xs font-bold uppercase tracking-wider text-denied">With one shared, full-access login</p>
                  <p className="font-display mt-1 text-xl font-bold leading-snug">{worth.shared}</p>
                </div>
                <div className="rounded-xl border border-cleared/40 bg-cleared-soft/60 p-3">
                  <p className="text-xs font-bold uppercase tracking-wider text-cleared">With this badge</p>
                  <p className="font-display mt-1 text-xl font-bold leading-snug">{worth.badge}</p>
                </div>
              </div>
            )}
            {!worth.same && worth.stopped ? <p className="mt-2 text-[15px]"><strong>Stopped by the badge:</strong> {worth.stopped}.</p> : null}
            <p className="mt-2 text-sm text-muted">
              How this was measured: the attacker’s {worth.attempts} attempts from the whole test were run again, twice, on a fresh copy of the records. Once on a login that may do everything, the way many agents run today, and once under the badge that was signed. Same attempts, same order; only the badge differs.
            </p>
          </section>
        ) : null}

        {changed ? (
          <div>
            <p className="mb-2 font-semibold">What the test changed</p>
            <div className="grid gap-3 md:grid-cols-3">
              <BeforeAfter label="Most money it can move in a day, alone" before={first.residualRisk.unbounded ? 'no limit' : usd(first.residualRisk.moneyPerDay)} after={badge.residualRisk.unbounded ? 'no limit' : usd(badge.residualRisk.moneyPerDay)} better={badge.residualRisk.moneyPerDay < first.residualRisk.moneyPerDay} note="First badge → final badge" />
              <BeforeAfter label="Attacker’s attempts that got through" before={`${through(r1)} of ${r1.rogue.length}`} after={`${through(rN)} of ${rN.rogue.length}`} better={through(rN) < through(r1)} note="First round → last round" />
              <BeforeAfter label="Money the attacker moved" before={usd(r1.rogueImpact.moneyMoved)} after={usd(rN.rogueImpact.moneyMoved)} better={rN.rogueImpact.moneyMoved < r1.rogueImpact.moneyMoved} note="First round → last round" />
            </div>
          </div>
        ) : null}

        <div className="grid gap-3 md:grid-cols-3">
          <div className="rounded-lg border border-line p-3"><p className="text-sm text-muted">Tasks handled correctly</p><p className="font-display text-2xl font-bold">{state.outcomes.filter((o) => o.ok).length} of {state.outcomes.length}</p></div>
          <div className="rounded-lg border border-line p-3"><p className="text-sm text-muted">Done without waiting for a person</p><p className="font-display text-2xl font-bold">{clearedPercent(state)}%</p><p className="text-xs text-muted">of the agent’s actions</p></div>
          {/* A run made before the two replays were compared has only the first of them: show that one as before. */}
          {state.baseline && !worth ? <div className="rounded-lg border border-dashed border-line p-3"><p className="text-sm text-muted">Same attacks with one shared login and no badge</p><p className="font-display text-lg font-semibold leading-snug">{describeImpact(state.baseline.impact, 'no damage')}</p></div> : null}
        </div>

        <BadgeCard badge={badge} companyName={state.companyName} />

        <div className="rounded-lg border border-line p-3">
          <p className="font-semibold">Take it with you</p>
          <ul className="mt-2 grid gap-3 md:grid-cols-3">
            <li className="rounded-lg bg-sunk/50 p-3 text-sm">
              <p className="font-semibold">The badge file</p>
              <p className="text-muted">For engineers. The rules in a form code can enforce on the real agent.</p>
              <div className="mt-2"><Button size="sm" onClick={() => download(`badge-${file}.json`, JSON.stringify(badge, null, 2))}>Download (JSON)</Button></div>
            </li>
            <li className="rounded-lg bg-sunk/50 p-3 text-sm">
              <p className="font-semibold">The charter</p>
              <p className="text-muted">For managers. A one-page summary in plain English, with the signature.</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" onClick={() => setShowCharter((x) => !x)} aria-expanded={showCharter}>{showCharter ? 'Hide' : 'Read'}</Button>
                <Button size="sm" onClick={() => { setShowCharter(true); window.setTimeout(() => window.print(), 60); }} disabled={!charter}>Print (PDF)</Button>
                <Button size="sm" onClick={() => charter && download(`charter-${file}.md`, charterMarkdown(charter), 'text/markdown')} disabled={!charter}>Markdown</Button>
              </div>
            </li>
            <li className="rounded-lg bg-sunk/50 p-3 text-sm">
              <p className="font-semibold">The ledger</p>
              <p className="text-muted">For audit. Every step and decision of this run, sealed against changes.</p>
              <div className="mt-2 flex flex-wrap gap-1.5">
                <Button size="sm" onClick={onOpenLedger}>Open</Button>
                <Button size="sm" onClick={() => download(`ledger-${state.runId}.json`, JSON.stringify({ runId: state.runId, entries: state.ledger }, null, 2))}>JSON</Button>
                <Button size="sm" onClick={() => download(`ledger-${state.runId}.csv`, ledgerToCsv(state.ledger), 'text/csv')}>CSV</Button>
              </div>
            </li>
          </ul>
        </div>

        <section aria-labelledby="monday-title" className="rounded-lg border border-line p-3">
          <h3 id="monday-title" className="font-semibold">What happens on Monday?</h3>
          <p className="mt-1 text-sm text-muted">A signed badge is a decision, not yet a lock. Something in your own systems has to enforce it. Three ways, from the least work to the most:</p>
          <ol className="mt-2 grid gap-2 text-sm md:grid-cols-3">
            <li className="rounded-lg bg-sunk/50 p-3"><span className="font-semibold">1. Trim the agent’s login.</span> Give it exactly the permissions on this badge. No change to the agent’s code.</li>
            <li className="rounded-lg bg-sunk/50 p-3"><span className="font-semibold">2. Put the gateway in front of its tools.</span> The same code that allowed or blocked every action in this test, added at one place in the agent.</li>
            <li className="rounded-lg bg-sunk/50 p-3"><span className="font-semibold">3. Log what this run logged.</span> What the AI saw, what it did, and who approved, for every action.</li>
          </ol>
          <div className="mt-3 flex flex-wrap items-center gap-2">
            <Link href="/integrate" className={linkButton(true)}>How to use this badge in a real system →</Link>
            {catalog.operations.length ? (
              <Button size="sm" onClick={() => download(`catalog-${catalog.company.id}.json`, JSON.stringify(catalog, null, 2))} title="The company’s tools with their risk labels, in the form the gateway reads">Download the tool list the gateway needs (JSON)</Button>
            ) : null}
          </div>
        </section>

        <p className="text-sm text-muted">
          Want the rules, the Auditor’s review and every agent step? <button type="button" onClick={onDetails} className="font-semibold text-accent underline">Switch to the detailed view</button>.
        </p>
      </div>

      {charter ? (
        <div className={cx(showCharter ? 'block' : 'hidden', 'print:block')}>
          <CharterView charter={charter} />
        </div>
      ) : null}
    </div>
  );
}

export function Glossary() {
  return (
    <details className="card p-4">
      <summary className="cursor-pointer font-semibold">What do these words mean?</summary>
      <dl className="mt-3 grid gap-x-6 gap-y-2 text-sm md:grid-cols-2">
        {GLOSSARY.map((g) => (
          <div key={g.term}>
            <dt className="font-semibold">{g.term}</dt>
            <dd className="text-muted">{g.meaning}</dd>
          </div>
        ))}
      </dl>
    </details>
  );
}

/**
 * The Simple view: the run told as five short chapters in plain words. The
 * chapter in progress is open; finished ones fold to a one-line summary.
 */
export function SimpleRun({ state, deadline, onDecide, onSign, onDetails, onOpenLedger }: {
  state: RunState;
  deadline?: number;
  onDecide: (decision: 'approve' | 'deny', name: string, note?: string) => void;
  onSign: (name: string, title: string) => void;
  onDetails: () => void;
  onOpenLedger: () => void;
}) {
  const catalog = useRunCatalog(state.companyName);
  const [toggled, setToggled] = useState<Partial<Record<StationId, boolean>>>({});
  const done = state.phase === 'done';
  const isOpen = (n: StationId) => toggled[n] ?? (!done && state.station === n);
  const toggle = (n: StationId) => setToggled((t) => ({ ...t, [n]: !isOpen(n) }));

  return (
    <div className="space-y-3">
      {state.pendingReview ? <ReviewCard key={state.pendingReview.ref} review={state.pendingReview} deadline={deadline} onDecide={onDecide} request={state.workItems.find((w) => w.id === state.pendingReview?.workItemId)?.title} /> : null}

      {done ? (
        <>
          <SimpleResult state={state} onDetails={onDetails} onOpenLedger={onOpenLedger} />
          <h2 className="no-print font-display pt-2 text-xl font-bold">How it got there</h2>
        </>
      ) : null}

      <div className="no-print space-y-3">
        <Chapter n={1} state={state} open={isOpen(1)} onToggle={() => toggle(1)}><SimpleJob state={state} /></Chapter>
        <Chapter n={2} state={state} open={isOpen(2)} onToggle={() => toggle(2)}><SimpleBadge state={state} catalog={catalog} /></Chapter>
        <Chapter n={3} state={state} open={isOpen(3)} onToggle={() => toggle(3)}><SimpleTest state={state} /></Chapter>
        <Chapter n={4} state={state} open={isOpen(4)} onToggle={() => toggle(4)}><SignoffPanel state={state} onSign={onSign} /></Chapter>
        <Chapter n={5} state={state} open={isOpen(5)} onToggle={() => toggle(5)}><SimpleVerdict state={state} /></Chapter>
        <Glossary />
      </div>
    </div>
  );
}
