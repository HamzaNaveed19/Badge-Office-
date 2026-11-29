import type { AgentId } from '@/lib/agents/protocol';
import { initialState, type RunState } from '@/lib/orchestrator/state';
import { orchestra, type OrchestraNode } from '@/lib/ui/plain';
import { cx } from '../ui';

/**
 * The run as a picture: eight AI agents, the code that checks every action and
 * the person who signs, left to right in the order work passes between them,
 * with the loop that sends the test's findings back to the badge.
 *
 * During a run each box shows whether it is working or finished and what it
 * handed on. With no run (`state` left out) the same picture explains the
 * design on the pages that describe it. It has no state of its own, so it
 * renders on the server as well as in the browser.
 */

const DOT: Record<OrchestraNode['status'], string> = {
  idle: 'bg-line',
  working: 'pulse-dot bg-accent',
  done: 'bg-cleared',
  degraded: 'bg-held',
};

const STATUS_WORD: Record<OrchestraNode['status'], string> = { idle: 'not started', working: 'working now', done: 'finished', degraded: 'finished, with a fallback' };

const KIND_NOTE: Record<OrchestraNode['kind'], string | undefined> = { agent: undefined, code: 'code, not AI', person: 'a human, not AI' };

function Node({ node, live, onPick }: { node: OrchestraNode; live: boolean; onPick?: (agent: AgentId) => void }) {
  const tone = node.kind === 'code' ? 'border-ink/70 bg-ink text-card' : node.kind === 'person' ? 'border-held bg-held-soft' : 'border-line bg-card';
  const muted = node.kind === 'code' ? 'text-card/75' : 'text-muted';
  const body = (
    <>
      <span className="flex items-center gap-1.5">
        {live ? <span aria-hidden="true" className={cx('h-2 w-2 shrink-0 rounded-full', DOT[node.status])} /> : null}
        <span className="font-semibold leading-tight">{node.name}</span>
        {live ? <span className="sr-only">: {STATUS_WORD[node.status]}</span> : null}
      </span>
      <span className={cx('block text-xs leading-snug', muted)}>{node.job}</span>
      {KIND_NOTE[node.kind] ? <span className={cx('block text-[11px] font-semibold uppercase tracking-wide', node.kind === 'person' ? 'text-held' : muted)}>{KIND_NOTE[node.kind]}</span> : null}
      {node.handed ? <span className={cx('mt-0.5 block text-xs font-semibold leading-snug', node.kind === 'code' ? 'text-card' : node.kind === 'person' ? 'text-held' : 'text-accent-strong')}>→ {node.handed}</span> : null}
    </>
  );
  const cls = cx('block w-full rounded-lg border px-2 py-1.5 text-left text-sm', tone, live && node.status === 'working' && 'ring-2 ring-accent/60');
  if (onPick && node.kind === 'agent') {
    return (
      <button type="button" onClick={() => onPick(node.id as AgentId)} title="See every step this agent took" className={cx(cls, 'hover:bg-sunk')}>
        {body}
      </button>
    );
  }
  return <div className={cls}>{body}</div>;
}

export function Orchestra({ state, onPick }: { state?: RunState; onPick?: (agent: AgentId) => void }) {
  // With no run, show the picture as it is before anything has started.
  const live = !!state && state.phase !== 'idle';
  const picture = orchestra(state ?? EMPTY);
  return (
    <section aria-label="Who hands work to whom" className="rounded-xl border border-line bg-card/60 p-3">
      <p className="mb-2 flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-muted">
        <span><strong className="text-ink">Eight AI agents, one job each.</strong> Work passes from left to right. Code checks every action, and a person signs.</span>
        {live ? <span>{picture.rewrites ? `Badge rewritten ${picture.rewrites === 1 ? 'once' : `${picture.rewrites} times`} after testing` : null}</span> : null}
      </p>
      <ol className="flex flex-col gap-2 lg:flex-row lg:items-stretch">
        {picture.stages.map((stage, i) => (
          <li key={i} className={cx('flex min-w-0 items-stretch gap-2', stage.nodes.length > 1 ? 'lg:flex-[1.5]' : 'lg:flex-1')}>
            {i > 0 ? <span aria-hidden="true" className="hidden self-center text-muted lg:block">→</span> : null}
            <div className={cx('flex min-w-0 flex-1 flex-col gap-1.5', stage.together && 'rounded-lg border border-dashed border-accent/60 p-1.5')}>
              {stage.together ? <span className="text-[11px] font-semibold uppercase tracking-wide text-accent-strong">{stage.together}</span> : null}
              {stage.nodes.map((node) => <Node key={node.id} node={node} live={live} onPick={onPick} />)}
            </div>
          </li>
        ))}
      </ol>
      <p className="mt-2 text-xs text-muted"><span aria-hidden="true">↺ </span>{picture.loop}</p>
    </section>
  );
}

/** The run before it starts: every agent idle, nothing handed on. */
const EMPTY: RunState = initialState();
