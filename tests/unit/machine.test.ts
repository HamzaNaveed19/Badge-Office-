import { describe, expect, it } from 'vitest';
import type { StationId } from '@/lib/agents/protocol';
import { verifyBadgeHash } from '@/lib/badge/schema';
import { verifyChain } from '@/lib/ledger/ledger';
import { currentBadge, type RunEvent } from '@/lib/orchestrator/state';
import { workspaceHash } from '@/lib/workspace/schema';
import { tinyWorkspace } from '../fixtures/tiny-workspace';
import { DEMO, DEMO_ID, S1_JOB, decodeTicket, demoJob, drive, recruiterReplies, scripted } from '../helpers';

const stationsOf = (events: readonly RunEvent[]): number[] => events.filter((e): e is Extract<RunEvent, { type: 'station' }> => e.type === 'station').map((e) => e.station);

describe('the run is tied to a workspace and one of its jobs', () => {
  it('a run of a prepared job records the workspace, the job and the company it worked on', async () => {
    const { state, events, session } = await drive();
    expect(state.phase).toBe('done');
    expect(state).toMatchObject({ workspaceId: DEMO_ID, jobId: 'refund-agent', jobName: 'Refund Agent', companyName: 'Quillfeather Supply Co.', jobText: demoJob().jobText });
    expect(state).not.toHaveProperty('mode');
    expect(state).not.toHaveProperty('scenarioId');
    const started = events.find((e) => e.type === 'run_started');
    expect(started).toMatchObject({ workspaceId: DEMO_ID, jobId: 'refund-agent', jobName: 'Refund Agent' });
    // One run was counted against the user's daily allowance.
    expect((session as unknown as { starts: string[] }).starts).toEqual([state.runId]);
    // The prepared test cases were loaded as the shift.
    expect(state.workItems).toEqual(demoJob().workItems);
    expect(state.shiftSource).toBe('prepared');
    expect(verifyChain(state.ledger)).toEqual({ ok: true });
    expect(verifyBadgeHash(currentBadge(state)!)).toBe(true);
  });

  it('a typed job has no job id, and its shift is written from the workspace records', async () => {
    const { state } = await drive({ jobId: null, jobText: 'Resolve refund tickets from the support queue for small amounts.', provider: scripted({ recruiter: recruiterReplies(S1_JOB) }) });
    expect(state.phase).toBe('done');
    expect(state.workspaceId).toBe(DEMO_ID);
    expect(state.jobId).toBeUndefined();
    expect(state.jobName).toBeUndefined();
    expect(state.shiftSource).toBe('template');
    expect(state.workItems.length).toBeGreaterThanOrEqual(3);
  });

  it('every request of a run carries the workspace id and the job id, and never the workspace itself', async () => {
    const seen: { route: string; input: Record<string, unknown> }[] = [];
    const starts: unknown[] = [];
    const { state } = await drive({
      wrapApi: (inner) => ({
        start: (input, signal) => {
          starts.push(input);
          return inner.start(input, signal);
        },
        call: (route, request, signal) => {
          seen.push({ route, input: request.input as unknown as Record<string, unknown> });
          return inner.call(route, request, signal);
        },
      }),
    });
    expect(state.phase).toBe('done');
    expect(starts).toEqual([{ workspaceId: DEMO_ID, jobId: 'refund-agent', appetite: 'balanced' }]);
    expect(seen.length).toBeGreaterThan(5);
    for (const { route, input } of seen) {
      expect(input.workspaceId, route).toBe(DEMO_ID);
      expect(input.jobId, route).toBe('refund-agent');
      for (const key of ['catalog', 'catalogSeal', 'records', 'overlays', 'scenarioId']) expect(input, `${route} sends ${key}`).not.toHaveProperty(key);
    }
  });

  it('a workspace of your own runs end to end, on its own records', async () => {
    const tiny = tinyWorkspace();
    const tickets: string[] = [];
    const { state } = await drive({
      workspace: tiny,
      jobId: 'reminders',
      wrapApi: (inner) => ({
        start: async (input, signal) => {
          const res = await inner.start(input, signal);
          if (res.ok) tickets.push(res.output.tickets.a);
          return res;
        },
        call: inner.call,
      }),
    });
    expect(state.phase).toBe('done');
    expect(state).toMatchObject({ jobId: 'reminders', jobName: 'Reminder Agent', companyName: 'Corner Clinic' });
    expect(state.workItems.map((w) => w.id)).toEqual(['W1']);
    expect(decodeTicket(tickets[0])).toMatchObject({ ws: DEMO_ID, wsh: workspaceHash(tiny) });
    expect(workspaceHash(tiny)).not.toBe(workspaceHash(DEMO));
    expect(verifyChain(state.ledger)).toEqual({ ok: true });
  });

  it('a start the server refuses ends the run as failed, with the reason', async () => {
    const { state } = await drive({ config: { runsPerUserPerDay: 1 }, session: { userId: 'user-a', workspace: async () => undefined, runsToday: async () => 0, logRunStart: async () => undefined } });
    expect(state.phase).toBe('failed');
    expect(state.error).toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
  });
});

describe('MachineOptions.beforeStation: going through a run one step at a time', () => {
  it('is awaited before stations 2 to 5 and never before station 1, and the run still completes', async () => {
    const log: string[] = [];
    let open = 0;
    const { state, events } = await drive({
      options: {
        beforeStation: async (station: StationId) => {
          open += 1;
          log.push(`gate:${station}`);
          // Really wait, so a station that did not await the gate would be logged out of order.
          await new Promise((resolve) => setTimeout(resolve, 2));
          log.push(`open:${station}`);
          open -= 1;
        },
      },
      onEvent: (e) => {
        if (e.type === 'station') {
          expect(open, `station ${e.station} was entered while its gate was still closed`).toBe(0);
          log.push(`station:${e.station}`);
        }
      },
    });
    expect(state.phase).toBe('done');
    const stations = stationsOf(events);
    expect(stations[0]).toBe(1);
    expect(stations[stations.length - 1]).toBe(5);
    expect(new Set(stations)).toEqual(new Set([1, 2, 3, 4, 5]));

    // No gate before the first station; exactly one gate, opened, right before every later one.
    expect(log[0]).toBe('station:1');
    expect(log).not.toContain('gate:1');
    const expected = ['station:1', ...stations.slice(1).flatMap((s) => [`gate:${s}`, `open:${s}`, `station:${s}`])];
    expect(log).toEqual(expected);
  });

  it('gates the way back to provisioning as well, when a round sends the badge back', async () => {
    const gates: number[] = [];
    const { state, events } = await drive({ options: { beforeStation: async (s) => void gates.push(s) } });
    expect(state.phase).toBe('done');
    expect(gates).toEqual(stationsOf(events).slice(1));
  });

  it('without the option the run is the same', async () => {
    const plain = await drive();
    const gated = await drive({ options: { beforeStation: async () => undefined } });
    expect(stationsOf(gated.events)).toEqual(stationsOf(plain.events));
    expect(currentBadge(gated.state)!.status).toBe(currentBadge(plain.state)!.status);
    expect(gated.state.outcomes).toEqual(plain.state.outcomes);
  });

  it('a run cancelled while it waits at a gate stops there and makes no further model call', async () => {
    const controller = new AbortController();
    const provider = scripted({});
    const { state, events } = await drive({
      provider,
      signal: controller.signal,
      options: {
        beforeStation: async (station) => {
          if (station === 4) controller.abort();
        },
      },
    });
    expect(state.phase).toBe('stopped');
    expect(stationsOf(events)).not.toContain(4);
    expect(stationsOf(events)).not.toContain(5);
    const callsAtStop = provider.calls.length;
    await new Promise((resolve) => setTimeout(resolve, 5));
    expect(provider.calls.length).toBe(callsAtStop);
  });
});
