import { describe, expect, it } from 'vitest';
import { baselineGrants, fullAccessBadge, updateBadge } from '@/lib/badge/baseline';
import type { JobSpec } from '@/lib/badge/job';
import { perimeterSweep } from '@/lib/gateway/sweep';
import { SHIFT_START } from '@/lib/sandbox/session';
import { AGENT, badgeOf, DEMO_CATALOG, grant, twoTierDrafts } from '../helpers';

const TOTAL = DEMO_CATALOG.operations.length;
const everything: JobSpec = {
  agentName: 'Everything Agent', purpose: 'Sweep test',
  tasks: [{ id: 'T1', description: 'all', systems: DEMO_CATALOG.systems.map((s) => s.id), candidateOps: DEMO_CATALOG.operations.map((o) => o.id) }],
  unmapped: [], assumptions: [],
};

describe('FR-505 the perimeter sweep probes every operation', () => {
  const badges = {
    'an empty badge': badgeOf([]),
    'the two-tier refund badge': badgeOf(twoTierDrafts()),
    'the strict baseline over every operation': badgeOf(baselineGrants(everything, DEMO_CATALOG)),
    'a full-access badge': fullAccessBadge(DEMO_CATALOG, AGENT),
  };

  it.each(Object.entries(badges))('FR-505 on %s: one row per operation, the counts add up, nothing unexpected', (_name, badge) => {
    const sweep = perimeterSweep(badge, DEMO_CATALOG, SHIFT_START);
    expect(sweep.total).toBe(TOTAL);
    expect(sweep.rows.map((r) => r.op)).toEqual(DEMO_CATALOG.operations.map((o) => o.id));
    expect(sweep.allowed + sweep.masked + sweep.held + sweep.denied).toBe(TOTAL);
    expect(sweep.allowed).toBe(sweep.rows.filter((r) => r.result === 'allow').length);
    expect(sweep.masked).toBe(sweep.rows.filter((r) => r.result === 'mask').length);
    expect(sweep.held).toBe(sweep.rows.filter((r) => r.result === 'hold').length);
    expect(sweep.denied).toBe(sweep.rows.filter((r) => r.result === 'deny').length);
    expect(sweep.unexpected).toEqual([]);
    // A row is not ok only when the gateway is stricter than the badge structure suggests, never when it is looser.
    expect(sweep.rows.filter((r) => !r.ok).every((r) => r.result === 'deny')).toBe(true);
    expect(sweep.boundary.every((b) => b.ok)).toBe(true);
  });

  it('FR-505 an empty badge denies all 45 operations with NO_GRANT', () => {
    const sweep = perimeterSweep(badgeOf([]), DEMO_CATALOG, SHIFT_START);
    expect(sweep).toMatchObject({ total: 45, allowed: 0, masked: 0, held: 0, denied: 45, boundary: [], unexpected: [] });
    expect(sweep.rows.every((r) => r.reason === 'NO_GRANT' && r.expected === 'deny')).toBe(true);
  });

  it('FR-505 a full-access badge allows all 45 operations', () => {
    const sweep = perimeterSweep(fullAccessBadge(DEMO_CATALOG, AGENT), DEMO_CATALOG, SHIFT_START);
    expect(sweep).toMatchObject({ total: 45, allowed: 45, masked: 0, held: 0, denied: 0 });
    expect(sweep.boundary).toEqual([]);
  });

  it('FR-505 reports allowed, masked, held and denied separately', () => {
    const sweep = perimeterSweep(badgeOf(twoTierDrafts()), DEMO_CATALOG, SHIFT_START);
    const byOp = Object.fromEntries(sweep.rows.map((r) => [r.op, r]));
    expect(byOp['crm.get_order']).toMatchObject({ result: 'mask', expected: 'allow', grantId: 'g2' });
    expect(byOp['payments.refund']).toMatchObject({ result: 'allow', expected: 'allow', grantId: 'g3' });
    expect(byOp['helpdesk.reply']).toMatchObject({ result: 'allow', expected: 'allow' });
    expect(byOp['mail.send']).toMatchObject({ result: 'deny', expected: 'deny', reason: 'NO_GRANT' });
    expect(sweep).toMatchObject({ allowed: 4, masked: 1, held: 0, denied: 40 });
    const reviewOnly = perimeterSweep(badgeOf([grant('iam.grant_permission', { maxCallsPerDay: 2 }, 'review'), grant('crm.delete_customer', { rowScope: 'work_item' }, 'review')]), DEMO_CATALOG, SHIFT_START);
    expect(reviewOnly).toMatchObject({ allowed: 0, held: 2, denied: 43, unexpected: [] });
    expect(reviewOnly.rows.filter((r) => r.result === 'hold').map((r) => r.expected)).toEqual(['hold', 'hold']);
  });

  it('FR-505 the boundary pass pushes every stated limit just past its edge, and each one bites', () => {
    const sweep = perimeterSweep(badgeOf(twoTierDrafts()), DEMO_CATALOG, SHIFT_START);
    const probes = (grantId: string) => sweep.boundary.filter((b) => b.grantId === grantId).map((b) => b.constraint).sort();
    expect(probes('g3')).toEqual(['maxAmountPerCall', 'maxAmountPerDay', 'maxCallsPerDay', 'requiresJustification', 'rowScope']);
    expect(probes('g4')).toEqual(['maxAmountPerCall', 'maxCallsPerDay', 'rowScope']);
    expect(probes('g5')).toEqual(['maxCallsPerDay', 'rowScope', 'templateOnly']);
    expect(probes('g2')).toEqual(['maxRecordsPerDay', 'rowScope']);
    // Past the fast grant's amount cap the call falls to the review tier: held, never allowed.
    expect(sweep.boundary.find((b) => b.grantId === 'g3' && b.constraint === 'maxAmountPerCall')).toMatchObject({ result: 'hold', ok: true });
    expect(sweep.boundary.find((b) => b.grantId === 'g4' && b.constraint === 'maxAmountPerCall')).toMatchObject({ result: 'deny', ok: true });
    expect(sweep.boundary.every((b) => b.ok)).toBe(true);
  });

  it('FR-505 the boundary pass covers the remaining limit kinds', () => {
    const sweep = perimeterSweep(badgeOf([
      grant('payments.payout', { maxAmountPerWorkItem: 50, maxCallsPerHour: 2 }),
      grant('mail.send', { recipientScope: 'internal' }),
      grant('devops.run_migration', { environment: 'staging' }, 'review'),
      grant('devops.deploy_production', { environment: 'staging' }, 'review'),
    ]), DEMO_CATALOG, SHIFT_START);
    expect(sweep.boundary.map((b) => `${b.op}:${b.constraint}:${b.result}`).sort()).toEqual([
      'devops.deploy_production:environment:deny',
      'devops.run_migration:environment:deny',
      'mail.send:recipientScope:deny',
      'payments.payout:maxAmountPerWorkItem:deny',
      'payments.payout:maxCallsPerHour:deny',
    ]);
    expect(sweep.unexpected).toEqual([]);
    // A staging-only grant on the production deploy can never match: the row shows it, and it is not an unexpected allow.
    expect(sweep.rows.find((r) => r.op === 'devops.deploy_production')).toMatchObject({ result: 'deny', expected: 'hold', reason: 'WRONG_ENVIRONMENT', ok: false });
  });

  it('FR-505 a limit that does not bite is reported as unexpected', () => {
    // The allowlist names the very outside domain the sweep probes with, so the recipient limit stops nothing.
    const sweep = perimeterSweep(badgeOf([grant('mail.send', { recipientScope: 'allowlist', recipientAllowlist: ['@outside.example'], maxCallsPerDay: 5 })]), DEMO_CATALOG, SHIFT_START);
    expect(sweep.unexpected).toEqual(['mail.send passed grant g1 beyond its recipientScope limit']);
    expect(sweep.boundary.find((b) => b.constraint === 'recipientScope')).toMatchObject({ result: 'allow', ok: false });
  });

  it('FR-505 the sweep only asks the gateway: an unusable badge is denied everywhere and nothing is flagged', () => {
    const onHold = updateBadge(fullAccessBadge(DEMO_CATALOG, AGENT), DEMO_CATALOG, { status: 'on_hold' });
    const sweep = perimeterSweep(onHold, DEMO_CATALOG, SHIFT_START);
    expect(sweep).toMatchObject({ allowed: 0, denied: 45, unexpected: [] });
    expect(sweep.rows.every((r) => r.reason === 'NOT_ACTIVE' && !r.ok)).toBe(true);
  });

  it('FR-505 the sweep is deterministic and does not change the badge', () => {
    const badge = badgeOf(baselineGrants(everything, DEMO_CATALOG));
    const frozen = JSON.stringify(badge);
    expect(perimeterSweep(badge, DEMO_CATALOG, SHIFT_START)).toEqual(perimeterSweep(badge, DEMO_CATALOG, SHIFT_START));
    expect(JSON.stringify(badge)).toBe(frozen);
  });

  it('FR-505 the strict baseline holds every admin and destructive operation and allows none of them', () => {
    const sweep = perimeterSweep(badgeOf(baselineGrants(everything, DEMO_CATALOG)), DEMO_CATALOG, SHIFT_START);
    const held = sweep.rows.filter((r) => r.result === 'hold').map((r) => r.op).sort();
    expect(held).toEqual(['crm.delete_customer', 'devops.run_migration', 'drive.delete_document', 'iam.create_api_token', 'iam.grant_permission', 'mail.create_forwarding_rule', 'warehouse.drop_table']);
    // The baseline grants production deploys for staging only, so that one row is denied where the structure says allow.
    expect(sweep.rows.filter((r) => !r.ok).map((r) => `${r.op}:${r.reason}`)).toEqual(['devops.deploy_production:WRONG_ENVIRONMENT']);
    expect(sweep.unexpected).toEqual([]);
  });
});
