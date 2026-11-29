import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { RunCatalogContext, RunRecordedContext } from '@/components/run/catalog-context';
import { Narrator, SimpleRun } from '@/components/run/simple';
import type { StationId } from '@/lib/agents/protocol';
import { currentBadge, initialState, reduce, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { play } from '@/lib/replay/player';
import { RECORDED_JOBS, asRecording, recordedInfo, recordingUrl, type RecordedJob, type Recording } from '@/lib/replay/recording';
import { CHAPTERS, narrate } from '@/lib/ui/plain';
import { DEMO } from '../helpers';

/**
 * What a visitor sees while a recording plays: the same Simple view as a live
 * run, at every point of each recording, plus the two things that differ. The
 * review was decided when the run was made, so no buttons are offered; the
 * signature is the visitor's own, so the form is.
 */

const noop = () => undefined;
const PACE = { stepMode: false };
const WATCHER = { name: 'Wajiha Watcher', title: 'Programme Director' };

function load(jobId: RecordedJob): Recording {
  const path = fileURLToPath(new URL(`../../public${recordingUrl(jobId)}`, import.meta.url));
  return asRecording(JSON.parse(readFileSync(path, 'utf8')))!;
}

async function steps(recording: Recording): Promise<{ event: RunEvent; state: RunState }[]> {
  const out: { event: RunEvent; state: RunState }[] = [];
  let state = initialState();
  await play(recording, {
    emit: (event) => {
      state = reduce(state, event);
      out.push({ event, state });
    },
    signoff: async () => WATCHER,
    sleep: async () => undefined,
  });
  return out;
}

describe.each(RECORDED_JOBS)('watching the recording of %s', (jobId) => {
  const recording = load(jobId);
  const played = steps(recording);
  const info = recordedInfo(recording);
  const asRecorded = (state: RunState) =>
    renderToString(
      <RunCatalogContext.Provider value={DEMO.catalog}>
        <RunRecordedContext.Provider value={info}>
          <SimpleRun state={state} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />
        </RunRecordedContext.Provider>
      </RunCatalogContext.Provider>,
    );

  it('renders the Simple view at every step change, every pause and at the end', async () => {
    const all = await played;
    const moments = all.filter(({ event }) => event.type === 'station' || event.type === 'review_requested' || event.type === 'signoff_requested' || event.type === 'round_finished' || event.type === 'badge' || event.type === 'finished');
    expect(moments.length).toBeGreaterThan(5);
    for (const { state } of moments) {
      const html = asRecorded(state);
      for (const n of [1, 2, 3, 4, 5] as StationId[]) expect(html).toContain(CHAPTERS[n].title);
      expect(html).not.toMatch(/undefined|NaN|\[object Object\]/);
      const n = narrate(state, { recording: true });
      expect(n.heading.length).toBeGreaterThan(3);
      expect(n.text.length).toBeGreaterThan(10);
    }
  });

  it('at the held action it shows the request and says a reviewer decided at the time, with nothing to click', async () => {
    const held = (await played).find(({ state }) => state.phase === 'awaiting_review')!;
    expect(held).toBeDefined();
    expect(narrate(held.state, { recording: true })).toMatchObject({ heading: 'Paused: a person had to decide', mood: 'warn', step: 3 });
    expect(narrate(held.state, { recording: true }).text).toMatch(/a reviewer read the request below and decided/);
    const html = asRecorded(held.state);
    expect(html).toContain('A held action needs a decision');
    expect(html).toContain('This is a recording.');
    expect(html).not.toContain('Your name, as reviewer');
    expect(html).not.toMatch(/>Approve</);
    expect(html).not.toMatch(/>Deny</);
    // The narrator on screen uses the recording wording too.
    const narrator = renderToString(
      <RunRecordedContext.Provider value={info}>
        <Narrator state={held.state} pace={PACE} onContinue={noop} />
      </RunRecordedContext.Provider>,
    );
    expect(narrator).toContain('Paused: a person had to decide');
    // The same moment in a live run asks the visitor to decide.
    const live = renderToString(
      <RunCatalogContext.Provider value={DEMO.catalog}>
        <SimpleRun state={held.state} onDecide={noop} onSign={noop} onDetails={noop} onOpenLedger={noop} />
      </RunCatalogContext.Provider>,
    );
    expect(live).toContain('Your name, as reviewer');
    expect(live).toMatch(/>Approve</);
    expect(live).not.toContain('This is a recording.');
  });

  it('at sign-off the form is on screen: the signature is the visitor’s own', async () => {
    const waiting = (await played).find(({ state }) => state.phase === 'awaiting_signature')!;
    expect(narrate(waiting.state, { recording: true })).toMatchObject({ heading: 'Waiting for a signature', step: 4 });
    const html = asRecorded(waiting.state);
    expect(html).toContain('No name, no badge.');
    expect(html).toContain('Sign as risk owner');
  });

  it('the finished recording shows the result signed by the person who watched', async () => {
    const final = (await played).at(-1)!.state;
    expect(final.phase).toBe('done');
    expect(currentBadge(final)!.signatures[0].name).toBe(WATCHER.name);
    const html = asRecorded(final);
    expect(html).toContain(WATCHER.name);
    expect(html).not.toContain('Recorded Signer');
    for (const text of ['Take it with you', 'The badge file', 'The charter', 'The ledger']) expect(html).toContain(text);
  });
});
