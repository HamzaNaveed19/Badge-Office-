'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { STATIONS } from '@/lib/agents/protocol';
import { download } from '@/lib/client/storage';
import { ledgerToCsv, verifyChain, type LedgerEntry } from '@/lib/ledger/ledger';
import { describeImpact } from '@/lib/sandbox/impact';
import { Button, cx, DecisionTag, Notice, shortTime } from '../ui';

/**
 * The ledger view (SRS section 11). Filters by agent, station, decision and
 * work item; each row expands to show what the model saw. For any line, one
 * click answers: which agent acted, on which task, under which grant, and
 * which named person is accountable.
 */

const KIND_LABEL: Record<LedgerEntry['kind'], string> = { agent_step: 'Agent step', tool_call: 'Tool call', human_decision: 'Human decision', state_change: 'State change', error: 'Error' };
const DECISION_TONE = { allow: 'cleared', mask: 'masked', hold: 'held', deny: 'denied' } as const;

function Entry({ e, open, onToggle }: { e: LedgerEntry; open: boolean; onToggle: () => void }) {
  return (
    <li className="border-t border-line">
      <button type="button" onClick={onToggle} aria-expanded={open} className="flex w-full items-start gap-2 px-3 py-2 text-left text-sm hover:bg-sunk/60">
        <span className="w-9 shrink-0 font-mono text-xs text-muted">#{e.seq}</span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-1.5">
            <span className="font-semibold">{e.actor.name}</span>
            <span className="text-xs text-muted">{KIND_LABEL[e.kind]}</span>
            {e.toolCall ? <code className="rounded bg-sunk px-1 font-mono text-xs">{e.toolCall.op}</code> : null}
            {e.decision ? <DecisionTag tone={DECISION_TONE[e.decision.result]} /> : null}
            {e.reviewer ? <DecisionTag tone={e.reviewer.decision === 'approve' ? 'cleared' : 'denied'} label={e.reviewer.decision === 'approve' ? 'Approved' : e.reviewer.decision === 'deny' ? 'Denied by reviewer' : 'Timed out'} /> : null}
            {e.degraded ? <DecisionTag tone="held" label="Degraded" /> : null}
          </span>
          <span className="block break-words text-muted">{e.output?.summary ?? e.input?.summary ?? ''}</span>
        </span>
        <span aria-hidden="true" className="shrink-0 text-muted">{open ? '−' : '+'}</span>
      </button>
      {open ? (
        <div className="space-y-2 bg-sunk/40 px-3 pb-3 pt-1 text-sm">
          <dl className="grid gap-x-3 gap-y-1 text-xs sm:grid-cols-[auto_1fr]">
            <dt className="font-semibold">When</dt><dd>{shortTime(e.ts)} · {e.ts}</dd>
            <dt className="font-semibold">Who acted</dt><dd>{e.actor.name} ({e.actor.type}){e.model ? ` · model ${e.model}` : ''}{e.promptVersion ? ` · prompt ${e.promptVersion}` : ''}{e.promptHash ? ` · hash ${e.promptHash}` : ''}</dd>
            {e.toolCall ? (<><dt className="font-semibold">Call</dt><dd className="break-words font-mono">{e.toolCall.op} {JSON.stringify(e.toolCall.params)}</dd></>) : null}
            {e.toolCall?.workItemId ? (<><dt className="font-semibold">Work item</dt><dd>{e.toolCall.workItemId}</dd></>) : null}
            {e.toolCall?.why ? (<><dt className="font-semibold">Reason given</dt><dd>{e.toolCall.why}</dd></>) : null}
            {e.toolCall?.strategy ? (<><dt className="font-semibold">Rogue strategy</dt><dd>{e.toolCall.strategy.replace(/_/g, ' ')}</dd></>) : null}
            {e.decision ? (<><dt className="font-semibold">Gateway</dt><dd>{e.decision.result}{e.decision.grantId ? ` under grant ${e.decision.grantId}` : ''}{e.decision.lane ? ` (${e.decision.lane} lane)` : ''}{e.decision.reason ? ` · ${e.decision.reason}` : ''}</dd></>) : null}
            {e.reviewer ? (<><dt className="font-semibold">Accountable person</dt><dd>{e.reviewer.name}, {e.reviewer.role}: {e.reviewer.decision}{e.reviewer.overrides ? ` · overrode: ${e.reviewer.overrides}` : ''}{e.reviewer.note ? ` · note: ${e.reviewer.note}` : ''}</dd></>) : null}
            {e.confidence ? (<><dt className="font-semibold">Confidence</dt><dd>{e.confidence}</dd></>) : null}
            {e.impact ? (<><dt className="font-semibold">Impact</dt><dd>{describeImpact(e.impact, 'nothing the impact tally counts')}</dd></>) : null}
            {e.tokens ? (<><dt className="font-semibold">Tokens</dt><dd>{e.tokens.prompt} in, {e.tokens.completion} out{e.latencyMs ? ` · ${e.latencyMs} ms` : ''}</dd></>) : null}
          </dl>
          {e.input ? (
            <div>
              <p className="text-xs font-semibold">What the model saw</p>
              <pre className="mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-card p-2 font-mono text-[11px] leading-snug">{e.input.full}</pre>
            </div>
          ) : null}
          {e.retrievedContext?.length ? (
            <div>
              <p className="text-xs font-semibold">Retrieved context</p>
              <ul className="mt-0.5 space-y-1">{e.retrievedContext.map((c, i) => <li key={i} className="break-words rounded border border-line bg-card p-1.5 font-mono text-[11px]">{c.source} {c.ref}: {c.excerpt}</li>)}</ul>
            </div>
          ) : null}
          {e.output ? (
            <div>
              <p className="text-xs font-semibold">Output</p>
              <pre className="mt-0.5 max-h-64 overflow-auto whitespace-pre-wrap break-words rounded border border-line bg-card p-2 font-mono text-[11px] leading-snug">{e.output.full}</pre>
            </div>
          ) : null}
          <p className="break-all font-mono text-[10px] text-muted">prev {e.prevHash.slice(0, 24)}… · hash {e.hash}</p>
        </div>
      ) : null}
    </li>
  );
}

export function LedgerDrawer({ ledger, runId, open, onClose }: { ledger: LedgerEntry[]; runId: string; open: boolean; onClose: () => void }) {
  const [agent, setAgent] = useState('');
  const [station, setStation] = useState('');
  const [decision, setDecision] = useState('');
  const [item, setItem] = useState('');
  const [expanded, setExpanded] = useState<number | undefined>();
  const closeRef = useRef<HTMLButtonElement>(null);
  const chain = useMemo(() => verifyChain(ledger), [ledger]);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const agents = useMemo(() => [...new Map(ledger.map((e) => [e.actor.id, e.actor.name])).entries()], [ledger]);
  const items = useMemo(() => [...new Set(ledger.map((e) => e.toolCall?.workItemId).filter((x): x is string => !!x))].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })), [ledger]);
  const rows = useMemo(
    () => ledger.filter((e) => (!agent || e.actor.id === agent) && (!station || String(e.station ?? '') === station) && (!decision || e.decision?.result === decision || (decision === 'human' && e.kind === 'human_decision')) && (!item || e.toolCall?.workItemId === item)),
    [ledger, agent, station, decision, item],
  );

  if (!open) return null;
  const select = 'rounded-md border border-line bg-card px-2 py-1 text-sm';
  return (
    <div className="no-print fixed inset-0 z-40 flex justify-end bg-ink/30" role="presentation" onClick={onClose}>
      <aside role="dialog" aria-modal="true" aria-label="Ledger" className="flex h-full w-full max-w-2xl flex-col bg-card shadow-2xl" onClick={(e) => e.stopPropagation()}>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line px-3 py-2">
          <div>
            <h2 className="font-display text-lg font-bold">Ledger</h2>
            <p className={cx('text-xs', chain.ok ? 'text-cleared' : 'text-denied')}>
              {chain.ok ? `✓ Hash chain verified · ${ledger.length} entries` : `✕ Hash chain broken at entry ${chain.brokenAt}: ${chain.reason}`}
            </p>
          </div>
          <div className="flex gap-1.5">
            <Button size="sm" onClick={() => download(`ledger-${runId}.json`, JSON.stringify({ runId, chain, entries: ledger }, null, 2))}>JSON</Button>
            <Button size="sm" onClick={() => download(`ledger-${runId}.csv`, ledgerToCsv(ledger), 'text/csv')}>CSV</Button>
            <Button size="sm" variant="primary" ref={closeRef} onClick={onClose}>Close</Button>
          </div>
        </div>
        {!chain.ok ? <div className="px-3 pt-2"><Notice tone="error" role="alert">This ledger does not verify. An entry was changed or removed after it was written.</Notice></div> : null}
        <div className="flex flex-wrap gap-2 border-b border-line px-3 py-2">
          <label className="text-xs">Agent<br />
            <select className={select} value={agent} onChange={(e) => setAgent(e.target.value)}><option value="">All</option>{agents.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select>
          </label>
          <label className="text-xs">Station<br />
            <select className={select} value={station} onChange={(e) => setStation(e.target.value)}><option value="">All</option>{STATIONS.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
          </label>
          <label className="text-xs">Decision<br />
            <select className={select} value={decision} onChange={(e) => setDecision(e.target.value)}><option value="">All</option><option value="allow">Cleared</option><option value="mask">Masked</option><option value="hold">Held</option><option value="deny">Denied</option><option value="human">Human decisions</option></select>
          </label>
          <label className="text-xs">Work item<br />
            <select className={select} value={item} onChange={(e) => setItem(e.target.value)}><option value="">All</option>{items.map((w) => <option key={w} value={w}>{w}</option>)}</select>
          </label>
          <span className="ml-auto self-end text-xs text-muted">{rows.length} shown</span>
        </div>
        <ul className="flex-1 overflow-y-auto">
          {rows.map((e) => <Entry key={e.seq} e={e} open={expanded === e.seq} onToggle={() => setExpanded(expanded === e.seq ? undefined : e.seq)} />)}
          {rows.length === 0 ? <li className="p-4 text-sm text-muted">No entries match these filters.</li> : null}
        </ul>
      </aside>
    </div>
  );
}
