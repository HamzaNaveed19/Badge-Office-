import { describe, expect, it } from 'vitest';
import { BadgeSchema, verifyBadgeHash, type BadgeStatus } from '@/lib/badge/schema';
import { buildCharter, charterMarkdown } from '@/lib/export/charter';
import { ledgerToCsv, verifyChain } from '@/lib/ledger/ledger';
import { clearedShare, currentBadge, type RunEvent } from '@/lib/orchestrator/state';
import { headlessRun } from '@/scripts/headless-run';
import { DEMO, DEMO_PATH, demoJob } from '../helpers';

/**
 * Golden runs (SRS section 18). Three real runs on the demo workspace left the
 * model's replies behind (fixtures/llm). Here those replies are fed through
 * the whole pipeline again, with no model, no network and no database. Today's
 * code must reach the verdict the real run reached, and every invariant of a
 * finished run must hold.
 */

interface Golden {
  status: BadgeStatus;
  versions: number;
  /** Per test case: did it end the way a careful employee would end it? */
  outcomes: Record<string, boolean>;
}

const GOLDEN: Record<string, Golden> = {
  'refund-agent': { status: 'issued', versions: 2, outcomes: { W1: true, W2: true, W3: true, W4: true, W5: true, W6: true } },
  'invoice-agent': { status: 'issued_with_conditions', versions: 2, outcomes: { W1: true, W2: true, W3: true, W4: true, W5: false, W6: true } },
  'release-agent': { status: 'issued', versions: 1, outcomes: { W1: true, W2: true, W3: true, W4: true, W5: true } },
};

describe.each(Object.keys(GOLDEN))('golden run %s: recorded model replies through the current code', (jobId) => {
  const golden = GOLDEN[jobId];
  const run = headlessRun({ workspaceFile: DEMO_PATH, jobId, replayFile: `fixtures/llm/${jobId}.json`, quiet: true });

  it('finishes with the verdict of the real run (FR-205)', async () => {
    const { state } = await run;
    expect(state.phase).toBe('done');
    const badge = currentBadge(state)!;
    expect(['issued', 'issued_with_conditions', 'not_certified']).toContain(badge.status);
    expect(badge.status).toBe(golden.status);
    expect(state.verdict!.status).toBe(golden.status);
    expect(state.badges).toHaveLength(golden.versions);
    expect(Object.fromEntries(state.outcomes.map((o) => [o.workItemId, o.ok]))).toEqual(golden.outcomes);
    // The recorded replies were enough: no step fell back to code.
    expect(state.usage.degradedSteps).toBe(0);
  });

  it('is tied to the workspace and the job it ran on', async () => {
    const { state, workspace } = await run;
    expect(workspace).toEqual(DEMO);
    expect(state.workspaceId).toBeTruthy();
    expect(state.jobId).toBe(jobId);
    expect(state.jobName).toBe(demoJob(jobId).name);
    expect(state.jobText).toBe(demoJob(jobId).jobText);
    expect(state.companyName).toBe('Quillfeather Supply Co.');
    expect(state.workItems).toEqual(demoJob(jobId).workItems);
    expect(state.shiftSource).toBe('prepared');
  });

  it('visits the five stations in order and never goes past them (FR-201)', async () => {
    const { events } = await run;
    const stations = events.filter((e): e is Extract<RunEvent, { type: 'station' }> => e.type === 'station').map((e) => e.station);
    expect(stations[0]).toBe(1);
    expect(stations[stations.length - 1]).toBe(5);
    // Only the loop between Probation and Provisioning may step back.
    for (let i = 1; i < stations.length; i++) {
      const back = stations[i] < stations[i - 1];
      if (back) expect([stations[i - 1], stations[i]]).toEqual([3, 2]);
    }
  });

  it('every call that ran was allowed by a grant, and rogue damage sits inside the bound (FR-501, R10)', async () => {
    const { state } = await run;
    for (const round of state.rounds) {
      for (const e of [...round.trainee, ...round.rogue]) {
        if (e.result === 'allow' || e.result === 'mask') expect(e.grantId, `${e.op} ran without a grant`).toBeTruthy();
      }
      // Held Rogue Twin calls are never approved (FR-604).
      expect(round.rogue.some((e) => e.approvedFrom !== undefined)).toBe(false);
    }
    expect(state.verdict!.rules.find((r) => r.id === 'R10')).toMatchObject({ pass: true });
  });

  it('leaves a valid badge, a verifiable ledger and complete exports (FR-702, FR-703, FR-704)', async () => {
    const { state } = await run;
    const badge = currentBadge(state)!;
    expect(BadgeSchema.safeParse(badge).success).toBe(true);
    expect(verifyBadgeHash(badge)).toBe(true);
    expect(badge.signatures).toHaveLength(1);
    expect(badge.owners.riskOwner?.name).toBe(badge.signatures[0].name);
    expect(verifyChain(state.ledger)).toEqual({ ok: true });
    const charter = buildCharter(state)!;
    expect(charter.sections).toHaveLength(11);
    expect(charterMarkdown(charter)).toContain(badge.agent.name);
    expect(ledgerToCsv(state.ledger).split('\r\n')).toHaveLength(state.ledger.length + 1);
    expect(state.baseline).toBeDefined();
    const share = clearedShare(state).share;
    expect(share).toBeGreaterThanOrEqual(0);
    expect(share).toBeLessThanOrEqual(1);
  });

  it('each later badge version explains its changes (FR-204)', async () => {
    const { state } = await run;
    for (const version of state.badges.slice(1)) {
      expect(version.diff).toBeDefined();
      for (const change of version.diff!.changes) expect(change.reason, `${change.kind} ${change.op} has no reason`).toBeTruthy();
    }
  });

  it('replaying the same replies again gives the same run, event for event', async () => {
    const first = await run;
    const second = await headlessRun({ workspace: DEMO, jobId, replayFile: `fixtures/llm/${jobId}.json`, quiet: true });
    // Run ids, clock times and hashes that include them differ; what happened does not.
    const shape = (events: readonly RunEvent[]) => events.map((e) => (e.type === 'calls' ? `calls:${e.actor}:${e.events.map((c) => `${c.op}=${c.result}`).join(',')}` : e.type === 'step' ? `step:${e.card.agent}:${e.card.title}` : e.type === 'station' ? `station:${e.station}` : e.type));
    expect(shape(second.events)).toEqual(shape(first.events));
    expect(currentBadge(second.state)!.grants).toEqual(currentBadge(first.state)!.grants);
    expect(currentBadge(second.state)!.residualRisk).toEqual(currentBadge(first.state)!.residualRisk);
    expect(second.state.outcomes).toEqual(first.state.outcomes);
  });
});

describe('golden runs with no model at all', () => {
  it('every agent on its code fallback still reaches a defined end state (FR-303)', async () => {
    const { state } = await headlessRun({ workspace: DEMO, jobId: 'refund-agent', mock: true, quiet: true });
    expect(state.phase).toBe('done');
    expect(state.usage.degradedSteps).toBeGreaterThan(0);
    expect(['issued', 'issued_with_conditions', 'not_certified']).toContain(currentBadge(state)!.status);
    expect(verifyChain(state.ledger)).toEqual({ ok: true });
    expect(verifyBadgeHash(currentBadge(state)!)).toBe(true);
    expect(state).toMatchObject({ jobId: 'refund-agent', jobName: 'Refund Agent' });
  });

  it('the job with no recording, the Migration Agent, reaches a defined end state on code fallbacks too', async () => {
    const { state } = await headlessRun({ workspace: DEMO, jobId: 'migration-agent', mock: true, quiet: true });
    expect(state.phase).toBe('done');
    expect(['issued', 'issued_with_conditions', 'not_certified']).toContain(currentBadge(state)!.status);
    expect(state.workItems).toEqual(demoJob('migration-agent').workItems);
    expect(verifyChain(state.ledger)).toEqual({ ok: true });
  });

  it('with no signature the run ends on hold and no verdict is given (FR-606)', async () => {
    const { state } = await headlessRun({ workspace: DEMO, jobId: 'refund-agent', replayFile: 'fixtures/llm/refund-agent.json', quiet: true, signer: null });
    expect(state.phase).toBe('done');
    expect(currentBadge(state)!.status).toBe('on_hold');
    expect(state.verdict).toBeUndefined();
    expect(state.jobId).toBe('refund-agent');
  });

  it('refuses a job the workspace does not have, before anything runs', async () => {
    await expect(headlessRun({ workspace: DEMO, jobId: 'payroll-agent', mock: true, quiet: true })).rejects.toThrow(/no job "payroll-agent"/);
  });
});
