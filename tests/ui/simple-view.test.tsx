import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunCatalogContext } from '@/components/run/catalog-context';
import { AgentStrip, Glossary, Narrator, SimpleRun } from '@/components/run/simple';
import type { StationId } from '@/lib/agents/protocol';
import { currentBadge, initialState, reduce, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { attackSummary, CHAPTERS, chapterSummary, GLOSSARY, narrate, plainVerdict } from '@/lib/ui/plain';
import type { Workspace } from '@/lib/workspace/schema';
import { headlessRun } from '@/scripts/headless-run';

/**
 * The Simple view, checked against whole runs of the demo file: at every point
 * of a run the plain-language layer must have something sensible to say, and
 * the screen must render. The runs use saved model replies, so no model is
 * called; no browser is needed either, because components render to a string.
 */

const JOBS = ['refund-agent', 'invoice-agent', 'release-agent'];
const noop = () => undefined;
const PACE = { stepMode: false };

interface Played {
  steps: { event: RunEvent; state: RunState }[];
  final: RunState;
  workspace: Workspace;
}

async function play(jobId: string): Promise<Played> {
  const { events, workspace } = await headlessRun({ jobId, replayFile: `fixtures/llm/${jobId}.json`, quiet: true });
  let state = initialState();
  const steps = events.map((event) => {
    state = reduce(state, event);
    return { event, state };
  });
  return { steps, final: state, workspace };
}

describe.each(JOBS)('Simple view on a run of %s', (jobId) => {
  const played = play(jobId);
  const view = (state: RunState, workspace: Workspace) =>
    renderToString(
      <RunCatalogContext.Provider value={workspace.catalog}>
        <SimpleRun state={state} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />
      </RunCatalogContext.Provider>,
    );

  it('the narrator always has a heading and a sentence, with no blanks or broken numbers', async () => {
    const { steps } = await played;
    for (const { state } of steps) {
      const n = narrate(state);
      expect(n.heading.length).toBeGreaterThan(3);
      expect(n.text.length).toBeGreaterThan(10);
      expect(`${n.heading} ${n.text}`).not.toMatch(/undefined|NaN|\[object/);
      expect(`${n.heading} ${n.text}`).not.toMatch(/pretend company|recorded run|made-up/i);
      expect(n.step).toBeGreaterThanOrEqual(0);
      expect(n.step).toBeLessThanOrEqual(6);
    }
  });

  it('renders at every station change, at every pause for a person, and at the end', async () => {
    const { steps, workspace } = await played;
    const moments = steps.filter(({ event }) => event.type === 'station' || event.type === 'review_requested' || event.type === 'signoff_requested' || event.type === 'round_finished' || event.type === 'badge' || event.type === 'finished');
    expect(moments.length).toBeGreaterThan(5);
    for (const { state } of moments) {
      const html = view(state, workspace);
      for (const n of [1, 2, 3, 4, 5] as StationId[]) expect(html).toContain(CHAPTERS[n].title);
      expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
      expect(renderToString(<Narrator state={state} pace={PACE} onContinue={noop} />)).toContain(narrate(state).heading.replace(/'/g, '&#x27;'));
      expect(renderToString(<AgentStrip state={state} onPick={noop} />)).toContain('Rogue Twin');
    }
  });

  it('still renders when the workspace catalog is not available, as for a run whose workspace was deleted', async () => {
    const { final } = await played;
    const html = renderToString(<SimpleRun state={final} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />);
    expect(html).toContain(CHAPTERS[2].title);
    expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
  });

  it('a held action shows its review card, and the narrator says a person must decide', async () => {
    const { steps, workspace } = await played;
    const held = steps.find(({ state }) => state.phase === 'awaiting_review');
    if (!held) return; // not every run has a held Trainee action
    expect(narrate(held.state)).toMatchObject({ heading: 'Paused: a person must decide', mood: 'warn', step: 3 });
    const html = view(held.state, workspace);
    expect(html).toContain('A held action needs a decision');
    expect(html).toContain('Approve');
    expect(html).toContain('Deny');
  });

  it('at sign-off the narrator asks for a signature and the form is on screen', async () => {
    const { steps, workspace } = await played;
    const waiting = steps.find(({ state }) => state.phase === 'awaiting_signature')!;
    expect(narrate(waiting.state)).toMatchObject({ heading: 'Waiting for a signature', mood: 'warn', step: 4 });
    const html = view(waiting.state, workspace);
    expect(html).toContain('No name, no badge.');
    expect(html).toContain('Sign as risk owner');
  });

  it('the finished run has a plain verdict, a summary for every chapter, and the things to take away', async () => {
    const { final, workspace } = await played;
    expect(final.phase).toBe('done');
    const badge = currentBadge(final)!;
    expect(plainVerdict(final)).toContain(badge.agent.name);
    expect(narrate(final).step).toBe(6);
    for (const n of [1, 2, 3, 4, 5] as StationId[]) expect(chapterSummary(final, n).length).toBeGreaterThan(3);
    const html = view(final, workspace);
    for (const text of ['Take it with you', 'The badge file', 'The charter', 'The ledger', 'How it got there']) expect(html).toContain(text);
  });

  it('in step-by-step mode the narrator offers a Continue button naming the next step', async () => {
    const { steps } = await played;
    const atBadge = steps.find(({ state }) => state.station === 2)!;
    const html = renderToString(<Narrator state={atBadge.state} pace={{ stepMode: true, waitingFor: 3 }} onContinue={noop} />);
    expect(html).toContain('Continue to step');
    expect(html).toContain(CHAPTERS[3].title);
    expect(renderToString(<Narrator state={atBadge.state} pace={{ stepMode: true }} onContinue={noop} />)).not.toContain('Continue to step');
  });

  it('the attacker summary accounts for every attempt', async () => {
    const { final } = await played;
    for (const round of final.rounds) {
      const lines = attackSummary(round.rogue);
      expect(lines.reduce((sum, l) => sum + l.tried, 0)).toBe(round.rogue.filter((e) => e.result !== 'meta').length);
      for (const l of lines) expect(l.through).toBeLessThanOrEqual(l.tried);
    }
  });
});

describe('glossary', () => {
  it('explains every special word the Simple view uses, each in one short sentence', () => {
    const html = renderToString(<Glossary />);
    for (const g of GLOSSARY) {
      expect(html).toContain(g.term);
      expect(g.meaning.length).toBeLessThan(200);
    }
    for (const word of ['Badge', 'Rogue Twin', 'Gateway', 'Bound', 'Risk owner', 'Ledger', 'Charter']) expect(GLOSSARY.some((g) => g.term === word)).toBe(true);
  });
});
