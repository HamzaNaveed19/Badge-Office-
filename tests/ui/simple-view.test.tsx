import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunCatalogContext } from '@/components/run/catalog-context';
import { Orchestra } from '@/components/run/orchestra';
import { Glossary, Narrator, SimpleRun } from '@/components/run/simple';
import { AGENTS, RUN_AGENTS, type StationId } from '@/lib/agents/protocol';
import { currentBadge, initialState, reduce, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { describeImpact } from '@/lib/sandbox/impact';
import { attackSummary, CHAPTERS, chapterSummary, comparison, GLOSSARY, narrate, orchestra, plainAsk, plainVerdict, roundRecap, testStory } from '@/lib/ui/plain';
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
      const picture = renderToString(<Orchestra state={state} onPick={noop} />);
      for (const id of RUN_AGENTS) expect(picture).toContain(AGENTS[id].name);
      expect(picture).not.toMatch(/undefined|NaN|\[object Object\]/);
    }
  });

  it('the picture of who hands what to whom follows the run: eight agents, the code and a person, each with what it handed on', async () => {
    const { steps, final } = await played;
    for (const { state } of steps) {
      const picture = orchestra(state);
      const nodes = picture.stages.flatMap((s) => s.nodes);
      // Eight AI agents, one piece of code and one person, each shown once.
      expect(nodes.map((n) => n.id).sort()).toEqual([...RUN_AGENTS, 'gateway', 'person'].sort());
      expect(nodes.filter((n) => n.kind === 'agent')).toHaveLength(8);
      for (const n of nodes) {
        if (n.kind === 'agent') expect(n.status).toBe(state.agents[n.id as (typeof RUN_AGENTS)[number]].status);
        expect(n.job.split(' ').length).toBeLessThanOrEqual(8);
        if (n.handed) expect(n.handed).not.toMatch(/undefined|NaN/);
      }
      expect(picture.rewrites).toBe(Math.max(0, state.badges.length - 1));
    }
    // The two that work at the same time on the same badge sit together, with the code that checks them.
    const done = orchestra(final);
    expect(done.stages.map((s) => s.nodes.map((n) => n.id))).toEqual([['recruiter'], ['provisioner'], ['lane_marshal', 'registrar', 'dispatcher'], ['trainee', 'rogue_twin', 'gateway'], ['person'], ['auditor']]);
    expect(done.stages[3].together).toMatch(/at the same time/);
    const node = (id: string) => done.stages.flatMap((s) => s.nodes).find((n) => n.id === id)!;
    const badge = currentBadge(final)!;
    expect(node('recruiter').handed).toBe(`${final.jobSpec!.tasks.length} tasks`);
    expect(node('provisioner').handed).toBe(`badge version ${badge.version}: ${badge.grants.length} permissions`);
    expect(node('dispatcher').handed).toBe(`${final.workItems.length} practice requests`);
    expect(node('person').handed).toBe(`signed by ${badge.signatures[0].name}`);
    expect(node('person').status).toBe('done');
    expect(node('gateway').status).toBe('done');
    expect(node('gateway').handed).toMatch(/^\d+ actions checked$/);
    const last = final.rounds.at(-1)!;
    expect(node('rogue_twin').handed).toBe(`${last.rogue.length} attempts: ${describeImpact(last.rogueImpact, 'no damage')}`);
    // While a round is still going the damage is not known yet, so only the attempts are counted.
    const midRound = steps.find(({ state }) => state.rounds.length === 1 && !state.rounds[0].finished && state.rounds[0].rogue.length > 0);
    if (midRound) expect(orchestra(midRound.state).stages[3].nodes[1].handed).toMatch(/^\d+ attempts? so far$/);
    expect(node('auditor').handed).toMatch(/^approved/);
    expect(done.loop).toMatch(final.badges.length > 1 ? /went back to the Provisioner, who rewrote the badge/ : /goes back to the Provisioner/);
    // With no run it is the same picture with nothing started: this is how the explaining pages show it.
    const still = renderToString(<Orchestra />);
    for (const id of RUN_AGENTS) expect(still).toContain(AGENTS[id].name);
    expect(still).toContain('code, not AI');
    expect(still).toContain('a human, not AI');
    expect(still).not.toContain('pulse-dot');
  });

  it('each finished round of the test is told in a sentence or two, with the attacker’s numbers', async () => {
    const { final } = await played;
    const story = testStory(final);
    expect(story).toHaveLength(final.rounds.filter((r) => r.finished).length);
    final.rounds.forEach((round, i) => {
      const line = roundRecap(final, round)!;
      expect(line).toBe(story[i]);
      expect(line.startsWith(`Round ${round.round}: `)).toBe(true);
      expect(line).not.toMatch(/undefined|NaN/);
      // It reports the damage, not how many calls the badge let pass.
      const damage = describeImpact(round.rogueImpact, '');
      if (damage) expect(line).toContain(`an attacker holding the same badge managed: ${damage}, in ${round.rogue.length} attempt`);
      else if (round.rogue.length) expect(line).toContain('and did no damage');
      expect(line).not.toMatch(/got through/);
      const rewritten = final.badges.some((b) => b.badge.version === round.badgeVersion + 1);
      expect(line.includes('So the badge was rewritten')).toBe(rewritten);
      if (!rewritten) expect(line.endsWith('Testing ended here.')).toBe(true);
    });
    // While the test step is open, the story so far is on screen. (A finished run folds the step to one line.)
    const { steps, workspace } = await played;
    const afterRound = steps.find(({ event }) => event.type === 'round_finished')!;
    expect(afterRound.state.station).toBe(3);
    const html = view(afterRound.state, workspace);
    expect(html).toContain('The test so far, in short');
    expect(html).toContain(roundRecap(afterRound.state, afterRound.state.rounds[0])!.replace(/'/g, '&#x27;'));
  });

  it('while the badge is being rewritten, the narrator says what the last test found', async () => {
    const { steps } = await played;
    const rewriting = steps.find(({ state, event }) => event.type === 'station' && state.station === 2 && state.rounds.length > 0);
    if (!rewriting) return; // a run whose first badge held needs no rewrite
    const n = narrate(rewriting.state);
    expect(n.heading).toBe('Tightening the badge');
    expect(n.text.startsWith(`Round ${rewriting.state.rounds.length}: `)).toBe(true);
    expect(n.text).toContain('The Provisioner agent is changing the badge');
    expect(n.text).not.toContain('So the badge was rewritten');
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
    // It says what the agent wants in the company's own words, and keeps the tool's id for whoever needs it.
    const review = held.state.pendingReview!;
    const tool = workspace.catalog.operations.find((o) => o.id === review.op)!;
    const ask = plainAsk(review.op, review.amount, workspace.catalog);
    expect(ask.startsWith(tool.description[0].toLowerCase() + tool.description.slice(1))).toBe(true);
    expect(narrate(held.state, { catalog: workspace.catalog }).text).toContain(`The agent wants to ${ask}.`);
    expect(narrate(held.state, { catalog: workspace.catalog }).text).not.toContain(review.op);
    expect(html).toContain('The agent wants to');
    expect(html).toContain(review.op);
    // The request it belongs to is named by its title, and a note can be left for the record.
    const request = held.state.workItems.find((w) => w.id === review.workItemId)!;
    expect(html).toContain(request.title.replace(/&/g, '&amp;').replace(/'/g, '&#x27;'));
    expect(html).toContain('A note for the record (optional)');
    // Only a card with a clock says what happens when nobody answers.
    expect(html).not.toContain('With no answer, the action is denied');
    const timed = renderToString(
      <RunCatalogContext.Provider value={workspace.catalog}>
        <SimpleRun state={held.state} deadline={Date.now() + 60_000} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />
      </RunCatalogContext.Provider>,
    );
    expect(timed).toContain('With no answer, the action is denied');
    // Without a catalog it falls back to the tool's id instead of saying nothing.
    expect(plainAsk(review.op, undefined)).toBe(`run ${review.op}`);
  });

  it('at sign-off the narrator asks for a signature and the form is on screen, needing only a name and a tick', async () => {
    const { steps, workspace } = await played;
    const waiting = steps.find(({ state }) => state.phase === 'awaiting_signature')!;
    expect(narrate(waiting.state)).toMatchObject({ heading: 'Waiting for a signature', mood: 'warn', step: 4 });
    const html = view(waiting.state, workspace);
    expect(html).toContain('No name, no badge.');
    expect(html).toContain('Sign as risk owner');
    // The role is offered ready-made; the name never is.
    expect(html).toMatch(/<input[^>]*value="Risk owner"/);
    expect(html).toMatch(/<input[^>]*placeholder="Type your name"[^>]*value=""|<input[^>]*value=""[^>]*placeholder="Type your name"/);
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

  it('the result opens with what the badge is worth: the same attempts with a full-access login and with the badge', async () => {
    const { final, workspace } = await played;
    const worth = comparison(final)!;
    expect(worth).toBeDefined();
    // The server puts a marker between a number and the words around it; take the markers out to read sentences.
    const html = view(final, workspace).replace(/<!-- -->/g, '');
    const at = (text: string) => html.indexOf(text);
    expect(at('What this badge is worth: the same attack, twice')).toBeGreaterThan(-1);
    // It comes before everything else in the result.
    expect(at('What this badge is worth')).toBeLessThan(at('Take it with you'));
    expect(at('What this badge is worth')).toBeLessThan(at('Tasks handled correctly'));
    expect(html).toContain(`${worth.attempts} attempts from the whole test were run again, twice`);
    expect(html).toContain('only the badge differs');
    if (worth.same) {
      expect(html).toContain('with a full-access login and with this badge alike');
      expect(html).not.toContain('With one shared, full-access login');
    } else {
      expect(html).toContain('With one shared, full-access login');
      expect(html).toContain(worth.shared);
      expect(html).toContain(worth.badge);
      if (worth.stopped) expect(html).toContain(`<strong>Stopped by the badge:</strong> ${worth.stopped}.`);
    }
    // The older single figure is not shown as well.
    expect(html).not.toContain('Same attacks with one shared login and no badge');
  });

  it('the result says what to do next, and hands over the tool list the gateway reads', async () => {
    const { final, workspace } = await played;
    const html = view(final, workspace);
    expect(html).toContain('What happens on Monday?');
    for (const road of ['Trim the agent’s login.', 'Put the gateway in front of its tools.', 'Log what this run logged.']) expect(html).toContain(road);
    expect(html).toContain('href="/integrate"');
    expect(html).toContain('Download the tool list the gateway needs (JSON)');
    // With no catalog to hand over, the button is not offered.
    const bare = renderToString(<SimpleRun state={final} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />);
    expect(bare).toContain('What happens on Monday?');
    expect(bare).not.toContain('Download the tool list the gateway needs');
  });

  it('a run saved before the two replays were compared still shows the full-access figure it has', async () => {
    const { final, workspace } = await played;
    const older: RunState = { ...final };
    delete older.underBadge;
    const html = view(older, workspace);
    expect(html).not.toContain('What this badge is worth');
    expect(html).toContain('Same attacks with one shared login and no badge');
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
