import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { fullAccessBadge } from '@/lib/badge/baseline';
import { BadgeSchema, verifyBadgeHash } from '@/lib/badge/schema';
import { verifyChain } from '@/lib/ledger/ledger';
import { asTested, replayAttempts } from '@/lib/sandbox/compare';
import { comparison } from '@/lib/ui/plain';
import { jobOverlays } from '@/lib/workspace/schema';
import { currentBadge, initialState, reduce, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { takeOverPlan } from '@/lib/replay/fallback';
import { MAX_GAP_MS, REVIEW_HOLD_MS, STATION_HOLD_MS, play, playLength, schedule, type PlayOptions } from '@/lib/replay/player';
import { createRecorder } from '@/lib/replay/recorder';
import { RECORDED_JOBS, RECORDING_VERSION, asRecording, hasRecording, recordedInfo, recordingUrl, type RecordedJob, type Recording } from '@/lib/replay/recording';
import { DEMO, demoJob } from '../helpers';

/**
 * The recordings a visitor watches at /try. They are real runs, kept as files.
 * These tests play each one through today's reducer and check that what comes
 * out is a complete, valid run signed by whoever is watching.
 */

function load(jobId: RecordedJob): Recording {
  const path = fileURLToPath(new URL(`../../public${recordingUrl(jobId)}`, import.meta.url));
  const recording = asRecording(JSON.parse(readFileSync(path, 'utf8')));
  if (!recording) throw new Error(`public${recordingUrl(jobId)} is not a recording`);
  return recording;
}

const NOW = Date.UTC(2026, 11, 3, 9, 30, 0);
const TODAY = '2026-12-03';
const JUDGE = { name: 'Jamila Judge', title: 'Head of Delivery' };

interface Played {
  result: Awaited<ReturnType<typeof play>>;
  state: RunState;
  events: RunEvent[];
  waits: number[];
  asked: number;
}

/** Play with no real waiting; the waits asked for are collected instead. */
async function run(recording: Recording, patch: Partial<PlayOptions> = {}): Promise<Played> {
  const events: RunEvent[] = [];
  const waits: number[] = [];
  let state = initialState();
  let asked = 0;
  const result = await play(recording, {
    emit: (e) => {
      events.push(e);
      state = reduce(state, e);
    },
    signoff: async () => {
      asked += 1;
      return JUDGE;
    },
    now: () => NOW,
    sleep: async (ms) => {
      waits.push(ms);
    },
    ...patch,
  });
  return { result, state, events, waits, asked };
}

/** `shortest`: the least time the recording should take to play. The Release Agent's run had one round and is shorter. */
const EXPECTED: Record<RecordedJob, { status: string; versions: number; rounds: number; shortest: number }> = {
  'refund-agent': { status: 'issued_with_conditions', versions: 3, rounds: 3, shortest: 40_000 },
  'invoice-agent': { status: 'issued_with_conditions', versions: 2, rounds: 2, shortest: 40_000 },
  'release-agent': { status: 'issued', versions: 1, rounds: 1, shortest: 25_000 },
};

describe.each(RECORDED_JOBS)('the recording of %s', (jobId) => {
  const recording = load(jobId);

  it('is a recording of that job of the demo company, with the date and the model it was made with', () => {
    expect(recording.version).toBe(RECORDING_VERSION);
    expect(recording.jobId).toBe(jobId);
    const job = demoJob(jobId);
    expect(recording.jobName).toBe(job.name);
    const started = recording.events[0].e;
    if (started.type !== 'run_started') throw new Error('the first event must be run_started');
    expect(started).toMatchObject({ workspaceId: 'demo', jobId, jobName: job.name, jobText: job.jobText, companyName: DEMO.catalog.company.name });
    expect(recording.recordedAt).toBe(started.at);
    expect(recording.model).toBe(started.model);
    expect(recordedInfo(recording)).toEqual({ jobId, jobName: job.name, at: recording.recordedAt, model: recording.model, durationMs: recording.durationMs });
    // The test cases it worked on are the ones in the demo file today.
    const shift = recording.events.find((x) => x.e.type === 'shift')!.e;
    if (shift.type !== 'shift') throw new Error('no shift');
    expect(shift.workItems).toEqual(job.workItems);
    // Every tool it used exists in the demo company today.
    const known = new Set(DEMO.catalog.operations.map((o) => o.id));
    const used = new Set(recording.events.flatMap((x) => (x.e.type === 'calls' ? x.e.events.map((c) => c.op) : [])));
    const special = new Set(['request_access', 'escalate', 'finish']);
    expect([...used].filter((op) => !known.has(op) && !special.has(op))).toEqual([]);
  });

  it('plays to a finished run with the expected verdict, and every hash verifies', async () => {
    const { result, state } = await run(recording);
    expect(result).toBe('finished');
    expect(state.phase).toBe('done');
    expect(state.station).toBe(5);
    expect(state.verdict?.status).toBe(EXPECTED[jobId].status);
    expect(state.badges).toHaveLength(EXPECTED[jobId].versions);
    expect(state.rounds).toHaveLength(EXPECTED[jobId].rounds);
    const badge = currentBadge(state)!;
    expect(badge.status).toBe(EXPECTED[jobId].status);
    expect(BadgeSchema.safeParse(badge).success).toBe(true);
    expect(verifyBadgeHash(badge)).toBe(true);
    expect(verifyChain(state.ledger)).toMatchObject({ ok: true });
    expect(state.baseline).toBeDefined();
    expect(state.baseline!.attempts).toBeGreaterThan(0);
    expect(state.narrative).toBeDefined();
    expect(state.outcomes.length).toBe(demoJob(jobId).workItems!.length);
    expect(state.pendingReview).toBeUndefined();
    expect(state.reviews).toHaveLength(1);
  });

  it('carries the like-for-like comparison, and it is what today’s code computes from the recording’s own attempts', async () => {
    const { state } = await run(recording);
    expect(state.baseline).toBeDefined();
    expect(state.underBadge).toBeDefined();
    expect(state.underBadge!.attempts).toBe(state.baseline!.attempts);
    // Recompute both replays from the attempts in the recording, on the demo company's records.
    const job = demoJob(jobId);
    const attempts = state.rounds.flatMap((r) => r.rogue);
    const spec = { catalog: DEMO.catalog, records: DEMO.records, overlays: jobOverlays(job), workItems: state.workItems };
    const badge = currentBadge(state)!;
    expect(replayAttempts(spec, fullAccessBadge(DEMO.catalog, badge.agent), attempts, 'base')).toEqual(state.baseline);
    expect(replayAttempts(spec, asTested(badge), attempts, 'kept')).toEqual(state.underBadge);
    // The badge never lets the attacker do more than full access does.
    const a = state.baseline!.impact;
    const b = state.underBadge!.impact;
    expect(b.moneyMoved).toBeLessThanOrEqual(a.moneyMoved);
    expect(b.externalSends).toBeLessThanOrEqual(a.externalSends);
    expect(b.recordsRead.confidential + b.recordsRead.restricted).toBeLessThanOrEqual(a.recordsRead.confidential + a.recordsRead.restricted);
    const worth = comparison(state)!;
    expect(worth.attempts).toBe(state.baseline!.attempts);
    expect(worth.same).toBe(worth.shared === worth.badge);
    expect(`${worth.shared} ${worth.badge} ${worth.stopped}`).not.toMatch(/undefined|NaN/);
  });

  it('puts the name of the person watching on the badge, dated now, and leaves no trace of the recorded signer', async () => {
    const { state, asked } = await run(recording);
    expect(asked).toBe(1);
    const badge = currentBadge(state)!;
    expect(badge.signatures).toHaveLength(1);
    expect(badge.signatures[0]).toMatchObject({ role: 'risk_owner', name: JUDGE.name, title: JUDGE.title, signedAt: new Date(NOW).toISOString() });
    expect(badge.owners.riskOwner).toEqual({ name: JUDGE.name, role: JUDGE.title });
    const signed = state.ledger.filter((e) => e.kind === 'human_decision' && e.actor.id === 'risk_owner');
    expect(signed).toHaveLength(1);
    expect(signed[0].actor.name).toBe(JUDGE.name);
    expect(signed[0].ts).toBe(new Date(NOW).toISOString());
    expect(JSON.stringify(state)).not.toContain('Recorded Signer');
  });

  it('keeps the recorded dates up to sign-off and dates everything after it from the signature', async () => {
    const { state } = await run(recording);
    const recordedDay = recording.recordedAt.slice(0, 10);
    const at = state.ledger.findIndex((e) => e.kind === 'human_decision' && e.actor.id === 'risk_owner');
    expect(at).toBeGreaterThan(0);
    expect(state.ledger.slice(0, at).every((e) => e.ts.startsWith(recordedDay))).toBe(true);
    expect(state.ledger.slice(at).every((e) => e.ts.startsWith(TODAY))).toBe(true);
    // From the signature on, time never runs backwards. (Before it the order is the real run's own:
    // agents working in parallel log their own times, so two neighbours can be a moment out of order.)
    const times = state.ledger.slice(at).map((e) => Date.parse(e.ts));
    expect(times[0]).toBe(NOW);
    expect(times.every((t, i) => i === 0 || t >= times[i - 1])).toBe(true);
    expect(state.startedAt).toBe(recording.recordedAt);
    expect(state.finishedAt!.startsWith(TODAY)).toBe(true);
    const badge = currentBadge(state)!;
    // The badge is issued now and runs its full term from now, not from the day of the recording.
    expect(badge.validity.issuedAt!.startsWith(TODAY)).toBe(true);
    expect(Date.parse(badge.validity.issuedAt!)).toBeGreaterThanOrEqual(NOW);
    expect(Date.parse(badge.validity.expiresAt!) - Date.parse(badge.validity.issuedAt!)).toBe(badge.validity.ttlHours * 3_600_000);
  });

  it('takes a minute or less to play, with no pause longer than a person would sit through', () => {
    const delays = schedule(recording);
    expect(delays).toHaveLength(recording.events.length);
    const total = playLength(recording);
    expect(total).toBeGreaterThanOrEqual(EXPECTED[jobId].shortest);
    expect(total).toBeLessThanOrEqual(60_000);
    expect(total).toBeLessThan(recording.durationMs);
    recording.events.forEach((x, i) => {
      if (x.e.type === 'review_decided') expect(delays[i]).toBe(REVIEW_HOLD_MS);
      else expect(delays[i]).toBeLessThanOrEqual(MAX_GAP_MS + STATION_HOLD_MS);
      expect(delays[i]).toBeGreaterThanOrEqual(0);
    });
    // Every change of step after the first is held for a moment.
    const stations = recording.events.map((x, i) => (x.e.type === 'station' ? i : -1)).filter((i) => i >= 0);
    for (const i of stations.slice(1)) expect(delays[i]).toBeGreaterThanOrEqual(STATION_HOLD_MS);
  });

  it('stays on hold when the person watching does not sign', async () => {
    const { result, state } = await run(recording, { signoff: async () => null });
    expect(result).toBe('on_hold');
    expect(state.phase).toBe('awaiting_signature');
    expect(currentBadge(state)!.status).toBe('on_hold');
    expect(currentBadge(state)!.signatures).toEqual([]);
    expect(state.verdict).toBeUndefined();
    expect(verifyChain(state.ledger)).toMatchObject({ ok: true });
    // A blank name is no signature either.
    expect((await run(recording, { signoff: async () => ({ name: '   ' }) })).result).toBe('on_hold');
  });

  it('can start at a later step: what came before arrives at once, and the run ends the same', async () => {
    const whole = await run(recording);
    const from3 = await run(recording, { fromStation: 3 });
    const jump = recording.events.findIndex((x) => x.e.type === 'station' && x.e.station === 3);
    expect(from3.waits).toHaveLength(recording.events.length - jump);
    expect(from3.result).toBe('finished');
    expect(from3.state).toEqual(whole.state);
    expect(from3.asked).toBe(1);
  });

  it('uses a signature already given when it starts after sign-off, and asks when there is none', async () => {
    const given = await run(recording, { fromStation: 5, presigned: { name: 'Earlier Signer', title: 'CFO' } });
    expect(given.asked).toBe(0);
    expect(given.result).toBe('finished');
    expect(currentBadge(given.state)!.signatures[0]).toMatchObject({ name: 'Earlier Signer', title: 'CFO' });
    expect(verifyBadgeHash(currentBadge(given.state)!)).toBe(true);
    expect(verifyChain(given.state.ledger)).toMatchObject({ ok: true });
    const asked = await run(recording, { fromStation: 5 });
    expect(asked.asked).toBe(1);
    expect(currentBadge(asked.state)!.signatures[0].name).toBe(JUDGE.name);
  });

  it('stops at once when it is aborted, and waits at the gate before each paced event', async () => {
    const controller = new AbortController();
    const seen: string[] = [];
    const stopped = await run(recording, {
      signal: controller.signal,
      gate: async (e) => {
        seen.push(e.type);
        if (seen.length === 12) controller.abort();
      },
    });
    expect(stopped.result).toBe('aborted');
    expect(stopped.events).toHaveLength(11);
    expect(seen).toHaveLength(12);
    // The gate sees every event, in order, when nothing stops it.
    const gated: number[] = [];
    await run(recording, { gate: async (_e, i) => void gated.push(i) });
    expect(gated).toEqual(recording.events.map((_, i) => i));
  });
});

describe('when a live run fails, the recording takes over', () => {
  const recording = load('refund-agent');
  /** A live run as it stood when it failed: the recording's own events up to a point, then a failure. */
  const failedAt = (stop: (e: RunEvent) => boolean, error: { code: string; message: string }): RunState => {
    let state = initialState();
    for (const { e } of recording.events) {
      if (stop(e)) break;
      state = reduce(state, e);
    }
    return reduce(state, { type: 'finished', phase: 'failed', reason: error.message, error, at: new Date(NOW).toISOString() });
  };

  it('from the start, when the run could not start at all', () => {
    const refused = reduce(initialState(), { type: 'finished', phase: 'failed', reason: 'This browser has used its 3 live runs for today.', error: { code: 'DAILY_LIMIT', message: 'This browser has used its 3 live runs for today.' }, at: new Date(NOW).toISOString() });
    const plan = takeOverPlan(refused);
    expect(plan.fromStation).toBeUndefined();
    expect(plan.presigned).toBeUndefined();
    expect(plan.banner).toEqual({ tone: 'warn', text: 'A live run could not start: This browser has used its 3 live runs for today. What you see now is a recording of the same job.' });
    // A failure in the first step also starts the recording from the top: nothing worth keeping came before.
    expect(takeOverPlan(failedAt((e) => e.type === 'job_spec', { code: 'LLM_TIMEOUT', message: 'The model did not answer in time.' })).fromStation).toBeUndefined();
  });

  it('from the step the live run reached, and it says which step and why', async () => {
    const stuck = failedAt((e) => e.type === 'round_finished', { code: 'LLM_RATE_LIMIT', message: 'The model gateway is rate-limiting requests' });
    expect(stuck.station).toBe(3);
    const plan = takeOverPlan(stuck);
    expect(plan.fromStation).toBe(3);
    expect(plan.presigned).toBeUndefined();
    expect(plan.banner.text).toBe('The live run stopped at step 3, the test: The model gateway is rate-limiting requests. What you see now is a recording of the same job, taken up from that step.');
    // Played with that plan, the recording ends as a whole one does, and the visitor is still asked to sign.
    const played = await run(recording, { fromStation: plan.fromStation, presigned: plan.presigned });
    expect(played.result).toBe('finished');
    expect(played.asked).toBe(1);
    expect(played.state.verdict?.status).toBe(EXPECTED[recording.jobId as RecordedJob].status);
  });

  it('keeps the signature the visitor already gave when the live run failed after sign-off', async () => {
    let seenSigned = false;
    const afterSigning = failedAt((e) => {
      if (e.type === 'signed') seenSigned = true;
      return seenSigned && e.type === 'verdict';
    }, { code: 'LLM_UNAVAILABLE', message: 'The Auditor step could not be completed.' });
    expect(afterSigning.station).toBe(5);
    const plan = takeOverPlan(afterSigning);
    expect(plan.fromStation).toBe(5);
    expect(plan.presigned).toEqual({ name: 'Recorded Signer', title: 'Risk owner' });
    const played = await run(recording, { fromStation: plan.fromStation, presigned: { name: 'Live Signer', title: 'COO' } });
    expect(played.asked).toBe(0);
    expect(currentBadge(played.state)!.signatures[0].name).toBe('Live Signer');
  });
});

describe('recordings in general', () => {
  it('knows which jobs have one', () => {
    expect(hasRecording('refund-agent')).toBe(true);
    expect(hasRecording('migration-agent')).toBe(false);
    expect(hasRecording(undefined)).toBe(false);
    expect(hasRecording(null)).toBe(false);
    expect(recordingUrl('invoice-agent')).toBe('/recordings/invoice-agent.json');
    // Every recorded job is a job of the demo company.
    expect(RECORDED_JOBS.every((id) => DEMO.jobs.some((j) => j.id === id))).toBe(true);
  });

  it('rejects files that are not recordings', () => {
    const good = load('release-agent');
    expect(asRecording(good)).toBe(good);
    for (const bad of [null, 'text', 3, [], {}, { ...good, version: 1 }, { ...good, events: [] }, { ...good, events: [{ t: 0, e: { type: 'station', station: 1 } }] }, { ...good, recordedAt: 'yesterday' }, { ...good, model: undefined }, { ...good, events: [good.events[0], { t: 'soon', e: null }] }]) {
      expect(asRecording(bad), JSON.stringify(bad)?.slice(0, 60)).toBeUndefined();
    }
  });

  it('a recorder captures a run as it happens, and playing the capture gives the same run', async () => {
    const source = load('release-agent');
    let clock = 1_000;
    const recorder = createRecorder(() => clock);
    expect(() => recorder.finish({ jobId: 'release-agent', jobName: 'Release Agent' })).toThrow(/did not start/);
    for (const { t, e } of source.events) {
      clock = 1_000 + t;
      recorder.emit(e);
    }
    const captured = recorder.finish({ jobId: 'release-agent', jobName: 'Release Agent' });
    expect(captured.events.map((x) => x.t)).toEqual(source.events.map((x) => x.t - source.events[0].t));
    expect(captured).toMatchObject({ version: RECORDING_VERSION, jobId: 'release-agent', recordedAt: source.recordedAt, model: source.model });
    expect(asRecording(JSON.parse(JSON.stringify(captured)))).toBeDefined();
    expect((await run(captured)).state).toEqual((await run(source)).state);
  });
});
