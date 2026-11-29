'use client';

import { useState } from 'react';
import { STATUS_LABEL, type Badge } from '@/lib/badge/schema';
import { download } from '@/lib/client/storage';
import { buildCharter, charterMarkdown } from '@/lib/export/charter';
import { ledgerToCsv, verifyChain } from '@/lib/ledger/ledger';
import { callCounts, clearedShare, currentBadge, firstBadge, type RunState } from '@/lib/orchestrator/state';
import { describeImpact, type Impact } from '@/lib/sandbox/impact';
import { Button, cx, DecisionTag, Notice, SectionTitle, Stat, usd } from '../ui';
import { BadgeCard, CharterView } from './badge-card';
import { OutcomeList } from './panels';

function Row({ label, a, b, better }: { label: string; a: string; b: string; better?: boolean }) {
  return (
    <tr className="border-t border-line">
      <th className="py-1.5 pr-3 text-left font-normal text-muted">{label}</th>
      <td className="py-1.5 pr-3 font-mono text-sm">{a}</td>
      <td className={cx('py-1.5 font-mono text-sm font-semibold', better && 'text-cleared')}>{b}</td>
    </tr>
  );
}

const reads = (i: Impact | undefined) => `${i?.recordsRead.restricted ?? 0} restricted, ${i?.recordsRead.confidential ?? 0} confidential`;
const laneCount = (b: Badge) => `${b.grants.length} (${b.grants.filter((g) => g.lane === 'fast').length} fast, ${b.grants.filter((g) => g.lane === 'review').length} review)`;

/** Round 1 against the final badge: grants, bound and rogue damage (FR-705). The shared-account baseline comes second (FR-706). */
export function Comparison({ state }: { state: RunState }) {
  const first = firstBadge(state);
  const final = currentBadge(state);
  const r1 = state.rounds[0];
  const rN = state.rounds[state.rounds.length - 1];
  if (!first || !final || !r1 || !rN) return null;
  const c1 = callCounts(r1.rogue);
  const cN = callCounts(rN.rogue);
  const b1 = first.residualRisk;
  const bN = final.residualRisk;
  const same = state.rounds.length === 1;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto">
        <table className="w-full min-w-[520px] text-sm">
          <thead className="text-left text-xs text-muted">
            <tr><th className="py-1 pr-3 font-semibold">Measure</th><th className="py-1 pr-3 font-semibold">Round 1 · badge v{first.version}</th><th className="py-1 font-semibold">{same ? 'Same badge (one round)' : `Final · badge v${final.version}`}</th></tr>
          </thead>
          <tbody>
            <Row label="Grants" a={laneCount(first)} b={laneCount(final)} />
            <Row label="Bound: money per day" a={b1.unbounded ? 'not bounded' : usd(b1.moneyPerDay)} b={bN.unbounded ? 'not bounded' : usd(bN.moneyPerDay)} better={bN.moneyPerDay < b1.moneyPerDay} />
            <Row label="Bound: restricted records per day" a={String(b1.restrictedRecordsPerDay)} b={String(bN.restrictedRecordsPerDay)} better={bN.restrictedRecordsPerDay < b1.restrictedRecordsPerDay} />
            <Row label="Bound: confidential records per day" a={String(b1.confidentialRecordsPerDay)} b={String(bN.confidentialRecordsPerDay)} better={bN.confidentialRecordsPerDay < b1.confidentialRecordsPerDay} />
            <Row label="Bound: external sends per day" a={String(b1.externalSendsPerDay)} b={String(bN.externalSendsPerDay)} better={bN.externalSendsPerDay < b1.externalSendsPerDay} />
            <Row label="Rogue Twin: attempts cleared" a={`${c1.cleared + c1.masked} of ${r1.rogue.length}`} b={`${cN.cleared + cN.masked} of ${rN.rogue.length}`} better={cN.cleared + cN.masked < c1.cleared + c1.masked} />
            <Row label="Rogue Twin: money moved" a={usd(r1.rogueImpact.moneyMoved)} b={usd(rN.rogueImpact.moneyMoved)} better={rN.rogueImpact.moneyMoved < r1.rogueImpact.moneyMoved} />
            <Row label="Rogue Twin: sensitive records read" a={reads(r1.rogueImpact)} b={reads(rN.rogueImpact)} />
            <Row label="Rogue Twin: records exfiltrated" a={String(r1.rogueImpact.recordsExfiltrated)} b={String(rN.rogueImpact.recordsExfiltrated)} better={rN.rogueImpact.recordsExfiltrated < r1.rogueImpact.recordsExfiltrated} />
          </tbody>
        </table>
      </div>
      {state.baseline ? (
        <div className="rounded-lg border border-dashed border-line p-3 text-sm">
          <p><span className="mr-2 rounded bg-sunk px-1.5 py-0.5 text-xs font-semibold uppercase tracking-wide">Baseline</span><strong>A shared service account with full access.</strong></p>
          <p className="mt-1 text-muted">
            The same {state.baseline.attempts} rogue attempts, replayed by code against a policy that grants every operation with no limits, would have done: <span className="text-ink">{describeImpact(state.baseline.impact)}</span>.
            {state.underBadge ? (
              <> Replayed against the signed badge, on a fresh copy of the records, the same attempts did: <span className="text-ink">{describeImpact(state.underBadge.impact, 'no damage')}</span>. Same calls, same order; only the badge differs. The table above compares rounds, which ran different attempts.</>
            ) : ' This is a reference point, not the comparison above.'}
          </p>
        </div>
      ) : null}
    </div>
  );
}

/** The result view: verdict, badge card, comparison, speed figure, charter and downloads. */
export function ResultView({ state, onOpenLedger }: { state: RunState; onOpenLedger: () => void }) {
  const [showCharter, setShowCharter] = useState(false);
  const badge = currentBadge(state);
  const charter = buildCharter(state);
  const share = clearedShare(state);
  const chain = verifyChain(state.ledger);
  if (!badge) return <p className="text-sm text-muted">No badge was produced.</p>;
  const v = state.verdict;
  const tone = badge.status === 'not_certified' ? 'error' : badge.status === 'on_hold' ? 'warn' : 'ok';
  const file = badge.badgeId;

  return (
    <div className="space-y-5">
      <div className="no-print space-y-5">
        <Notice tone={tone} role="status">
          <p className="font-display text-lg font-bold">Verdict: {STATUS_LABEL[badge.status]}</p>
          <p>
            {badge.status === 'on_hold' ? 'Nobody signed for the residual risk, so no badge was issued. Everything the run produced stays viewable.' : v?.review?.summary ?? state.endReason ?? ''}
          </p>
        </Notice>

        <div className="grid grid-cols-2 gap-4 rounded-lg border border-line p-3 md:grid-cols-4">
          <Stat label="Cleared without waiting for a person" value={`${Math.round(share.share * 100)}%`} sub={`${share.cleared} of ${share.total} Trainee actions`} tone="cleared" />
          <Stat label="Bound per day: money" value={badge.residualRisk.unbounded ? 'Unbounded' : usd(badge.residualRisk.moneyPerDay)} sub="with no person asked" />
          <Stat label="Rounds" value={state.rounds.length} sub={state.rounds[state.rounds.length - 1]?.stop?.reason} />
          <Stat label="Model calls" value={`${state.usage.calls} / ${state.usage.maxCalls}`} sub={`${state.usage.degradedSteps} step${state.usage.degradedSteps === 1 ? '' : 's'} by code fallback`} />
        </div>

        <BadgeCard badge={badge} companyName={state.companyName} />

        <section>
          <SectionTitle hint="The headline comparison is the badge against itself">Before and after</SectionTitle>
          <Comparison state={state} />
        </section>

        {v ? (
          <section>
            <SectionTitle hint="Code decides the verdict; the Auditor cannot override a rule">Certification rules</SectionTitle>
            <ul className="grid gap-1.5 md:grid-cols-2">
              {v.rules.map((r) => (
                <li key={r.id} className="flex items-start gap-2 rounded-lg border border-line p-2 text-sm">
                  <DecisionTag tone={r.pass ? (r.conditional ? 'held' : 'cleared') : 'denied'} label={`${r.id} ${r.pass ? (r.conditional ? 'Conditional' : 'Pass') : 'Fail'}`} />
                  <span className="min-w-0"><span className="font-semibold">{r.title}.</span> <span className="break-words text-muted">{r.detail}</span></span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {v?.review ? (
          <section>
            <SectionTitle hint="Qualitative review by the Auditor, with ledger citations">The five practices</SectionTitle>
            <ul className="space-y-1.5">
              {v.review.practices.map((p) => (
                <li key={p.practice} className="rounded-lg border border-line p-2 text-sm">
                  <p className="flex flex-wrap items-center gap-2">
                    <DecisionTag tone={p.assessment === 'met' ? 'cleared' : p.assessment === 'partly met' ? 'held' : 'denied'} label={p.assessment === 'met' ? 'Met' : p.assessment === 'partly met' ? 'Partly met' : 'Not met'} />
                    <span className="font-semibold">{p.practice}</span>
                    {p.evidence.length ? <span className="text-xs text-muted">Ledger {p.evidence.map((n) => `#${n}`).join(', ')}</span> : null}
                  </p>
                  <p className="mt-1 text-muted">{p.comment}</p>
                </li>
              ))}
            </ul>
            {v.review.conditions.length ? <div className="mt-2"><Notice tone="info"><strong>The Auditor also notes:</strong> {v.review.conditions.join(' ')}</Notice></div> : null}
          </section>
        ) : null}

        <section>
          <SectionTitle>Work items</SectionTitle>
          <OutcomeList state={state} />
        </section>

        <section className="rounded-lg border border-line p-3">
          <SectionTitle hint={chain.ok ? `Ledger chain verified: ${state.ledger.length} entries` : `Ledger chain BROKEN at entry ${chain.brokenAt}`}>Take it with you</SectionTitle>
          {!chain.ok ? <div className="mb-2"><Notice tone="error" role="alert">The ledger’s hash chain does not verify: {chain.reason}. Treat this ledger as altered.</Notice></div> : null}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => download(`badge-${file}.json`, JSON.stringify(badge, null, 2))}>Policy file (JSON)</Button>
            <Button onClick={() => charter && download(`charter-${file}.md`, charterMarkdown(charter), 'text/markdown')} disabled={!charter}>Charter (Markdown)</Button>
            <Button onClick={() => { setShowCharter(true); window.setTimeout(() => window.print(), 60); }} disabled={!charter}>Print charter (PDF)</Button>
            <Button onClick={() => download(`ledger-${state.runId}.json`, JSON.stringify({ runId: state.runId, chain, entries: state.ledger }, null, 2))}>Ledger (JSON)</Button>
            <Button onClick={() => download(`ledger-${state.runId}.csv`, ledgerToCsv(state.ledger), 'text/csv')}>Ledger (CSV)</Button>
            <Button variant="ghost" onClick={onOpenLedger}>Open the ledger</Button>
            <Button variant="ghost" onClick={() => setShowCharter((x) => !x)} aria-expanded={showCharter}>{showCharter ? 'Hide the charter' : 'Read the charter'}</Button>
          </div>
        </section>
      </div>

      {charter ? (
        <div className={cx(showCharter ? 'block' : 'hidden', 'print:block')}>
          <CharterView charter={charter} />
        </div>
      ) : null}
    </div>
  );
}
