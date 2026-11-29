'use client';

import { AGENTS, RUN_AGENTS, STATIONS, type AgentId, type StationId } from '@/lib/agents/protocol';
import type { AgentStatus, RunState, StepCard } from '@/lib/orchestrator/state';
import { cx, DecisionTag, Op } from '../ui';

/** Five stations; the current one is marked and carries its caption (FR-201, FR-105). */
export function Stepper({ state, view, onView }: { state: RunState; view: StationId | 'result'; onView: (v: StationId | 'result') => void }) {
  const done = state.phase === 'done';
  const caption = view === 'result' ? 'The badge, the charter, the comparison and the ledger.' : STATIONS.find((s) => s.id === view)?.caption;
  return (
    <nav aria-label="Stations" className="card p-3">
      <ol className="flex flex-wrap gap-1.5">
        {STATIONS.map((s) => {
          const reached = state.station >= s.id;
          const current = state.station === s.id && !done;
          const selected = view === s.id;
          return (
            <li key={s.id} className="min-w-0 flex-1 basis-28">
              <button
                type="button"
                onClick={() => onView(s.id)}
                disabled={!reached}
                aria-current={current ? 'step' : undefined}
                aria-pressed={selected}
                className={cx(
                  'flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm transition-colors disabled:cursor-not-allowed',
                  selected ? 'border-accent bg-accent-soft' : 'border-line bg-card hover:bg-sunk',
                  !reached && 'opacity-50',
                )}
              >
                <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-full font-mono text-xs font-bold', current ? 'bg-accent text-white' : reached ? 'bg-cleared-soft text-cleared' : 'bg-sunk text-muted')}>
                  {reached && !current ? '✓' : s.id}
                </span>
                <span className="min-w-0">
                  <span className="block truncate font-semibold">{s.name}</span>
                  <span className="block text-xs text-muted">{current ? 'In progress' : reached ? 'Done' : 'Waiting'}</span>
                </span>
              </button>
            </li>
          );
        })}
        <li className="min-w-0 flex-1 basis-28">
          <button
            type="button"
            onClick={() => onView('result')}
            disabled={!done}
            aria-pressed={view === 'result'}
            className={cx('flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-sm disabled:cursor-not-allowed', view === 'result' ? 'border-accent bg-accent-soft' : 'border-line bg-card hover:bg-sunk', !done && 'opacity-50')}
          >
            <span className={cx('grid h-6 w-6 shrink-0 place-items-center rounded-full font-mono text-xs font-bold', done ? 'bg-accent text-white' : 'bg-sunk text-muted')}>★</span>
            <span className="min-w-0">
              <span className="block truncate font-semibold">Result</span>
              <span className="block text-xs text-muted">{done ? 'Ready' : 'Waiting'}</span>
            </span>
          </button>
        </li>
      </ol>
      {caption ? <p className="mt-2 text-sm text-muted">{caption}</p> : null}
    </nav>
  );
}

const STATUS_WORD: Record<AgentStatus, string> = { idle: 'Idle', working: 'Working', done: 'Done', degraded: 'Degraded' };
const STATUS_DOT: Record<AgentStatus, string> = { idle: 'bg-line', working: 'bg-accent pulse-dot', done: 'bg-cleared', degraded: 'bg-held' };

/** Eight agents with role, status, tools and prompt version (FR-305). Clicking one shows its steps. */
export function Roster({ state, selected, onSelect }: { state: RunState; selected?: AgentId; onSelect: (agent: AgentId | undefined) => void }) {
  return (
    <aside aria-label="Agent roster" className="card p-3">
      <h2 className="mb-2 text-xs font-bold uppercase tracking-wider text-muted">Agents</h2>
      <ul className="grid grid-cols-2 gap-1.5 lg:grid-cols-1">
        {RUN_AGENTS.map((id) => {
          const meta = AGENTS[id];
          const a = state.agents[id];
          const active = selected === id;
          return (
            <li key={id}>
              <button
                type="button"
                onClick={() => onSelect(active ? undefined : id)}
                aria-pressed={active}
                title={`${meta.job}. Tools: ${meta.tools.join(', ') || 'none'}. Fallback: ${meta.fallback}.`}
                className={cx('w-full rounded-lg border px-2.5 py-1.5 text-left', active ? 'border-accent bg-accent-soft' : 'border-line hover:bg-sunk')}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className="truncate text-sm font-semibold">{meta.name}</span>
                  <span className="flex shrink-0 items-center gap-1 text-xs text-muted">
                    <span aria-hidden="true" className={cx('h-2 w-2 rounded-full', STATUS_DOT[a.status])} />
                    {STATUS_WORD[a.status]}
                  </span>
                </span>
                <span className="mt-0.5 block text-xs leading-snug text-muted">{meta.job}</span>
                <span className="mt-1 hidden flex-wrap gap-x-2 gap-y-0.5 text-[11px] text-muted lg:flex">
                  <span>{meta.stationName}</span>
                  <span>Tools: {meta.tools.length ? meta.tools.join(', ') : 'none'}</span>
                  {a.promptVersion ? <span className="font-mono">{a.promptVersion}</span> : null}
                  <span>{a.steps} step{a.steps === 1 ? '' : 's'}</span>
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </aside>
  );
}

/** Each agent step as a card with its plan, actions and result (FR-306). */
export function StepList({ steps, emptyText }: { steps: StepCard[]; emptyText?: string }) {
  if (steps.length === 0) return emptyText ? <p className="text-sm text-muted">{emptyText}</p> : null;
  return (
    <ol className="space-y-2">
      {steps.map((s) => (
        <li key={s.id} className="rise rounded-lg border border-line bg-card p-3">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-sm">
              <span className="font-semibold">{AGENTS[s.agent].name}</span>
              <span className="text-muted"> · </span>
              {s.title}
            </p>
            <p className="flex flex-wrap items-center gap-x-2 text-[11px] text-muted">
              {s.degraded ? <DecisionTag tone="held" label="Degraded: code fallback" /> : null}
              {s.modelCalls === 0 && !s.degraded ? <span>No model call</span> : null}
              {s.model ? <span className="font-mono">{s.model}</span> : null}
              {s.promptVersion ? <span className="font-mono">{s.promptVersion}</span> : null}
              {s.latencyMs ? <span>{(s.latencyMs / 1000).toFixed(1)}s</span> : null}
              {s.waitedMs ? <span>waited {Math.round(s.waitedMs / 1000)}s for the rate limit</span> : null}
            </p>
          </div>
          {s.plan ? (
            <p className="mt-1 text-sm">
              <span className="text-xs font-semibold uppercase tracking-wide text-muted">Plan </span>
              {s.plan}
            </p>
          ) : null}
          {s.lines.length ? (
            <ul className="mt-1.5 space-y-1 text-sm">
              {s.lines.map((l, i) => (
                <li key={i} className="flex items-start gap-2">
                  {l.tone && l.tone !== 'info' ? <DecisionTag tone={l.tone} /> : <span aria-hidden="true" className="mt-2 h-1 w-1 shrink-0 rounded-full bg-muted" />}
                  <span className="min-w-0 break-words">{l.text.replace(/: (Cleared|Held|Masked|Denied|Error|Noted)/, '')}</span>
                </li>
              ))}
            </ul>
          ) : null}
          {s.result ? <p className="mt-1.5 border-t border-line pt-1.5 text-sm text-muted">{s.result}</p> : null}
        </li>
      ))}
    </ol>
  );
}

export function OpList({ ops }: { ops: string[] }) {
  return (
    <span className="inline-flex flex-wrap gap-1">
      {ops.map((o) => <Op key={o}>{o}</Op>)}
    </span>
  );
}
