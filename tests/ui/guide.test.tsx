import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { Guide } from '@/components/guide/guide';
import { WorkspaceContents } from '@/components/workspace/workspace-ui';
import type { WorkspaceDetail } from '@/lib/client/api';
import { EXAMPLE, FACTS_CHECKED, HEADLINE_STATS, INCIDENTS, STATS, TRENDS, stat, type Source } from '@/lib/guide/facts';
import { clearedShare, currentBadge } from '@/lib/orchestrator/state';
import { describeBound } from '@/lib/risk/bound';
import { describeImpact } from '@/lib/sandbox/impact';
import { comparison } from '@/lib/ui/plain';
import { workspaceHash, workspaceStats, workspaceToFile } from '@/lib/workspace/schema';
import { headlessRun } from '@/scripts/headless-run';
import { loadWorkspaceFile } from '@/scripts/_workspace';

/**
 * The guide is the first thing a newcomer reads, so it is held to two rules:
 * every figure names where it came from, and the worked example says exactly
 * what a run of the demo file produces.
 */

vi.mock('next/link', () => ({
  default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a>,
}));

/** React marks the joins between text and values with empty comments; a reader never sees them. */
const text = (markup: string) => markup.replace(/<!-- -->/g, '');
const html = () => text(renderToString(<Guide signedIn={false} />));

const sources = (): Source[] => [...STATS.map((s) => s.source), ...TRENDS.map((t) => t.source), ...INCIDENTS.flatMap((i) => i.sources)];

describe('facts and figures', () => {
  it('every figure, trend and case has a source with a web address and a date', () => {
    expect(sources().length).toBeGreaterThan(15);
    for (const s of sources()) {
      expect(s.name.length).toBeGreaterThan(5);
      expect(s.url).toMatch(/^https:\/\/[a-z0-9.-]+\.[a-z]{2,}\//);
      expect(s.date).toMatch(/20\d\d/);
    }
    expect(FACTS_CHECKED).toMatch(/20\d\d/);
  });

  it('surveys paid for by a vendor are labelled, and say who was asked', () => {
    const vendor = STATS.filter((s) => s.vendorSurvey);
    expect(vendor.length).toBeGreaterThan(2);
    for (const s of vendor) expect(s.source.basis, s.id).toMatch(/survey|interviews/i);
  });

  it('each real case names what was missing and what the app does about it', () => {
    expect(INCIDENTS.length).toBeGreaterThanOrEqual(3);
    for (const i of INCIDENTS) {
      expect(i.what.length, i.id).toBeGreaterThan(120);
      expect(i.missing.length, i.id).toBeGreaterThan(30);
      expect(i.here.length, i.id).toBeGreaterThan(30);
      expect(i.when, i.id).toMatch(/20\d\d/);
    }
  });

  it('the start page figures exist', () => {
    for (const id of HEADLINE_STATS) expect(stat(id).value).toBeTruthy();
    expect(() => stat('nothing')).toThrow();
  });
});

describe('the guide page', () => {
  it('renders all nine chapters, each case and each figure with a link to its source', () => {
    const page = html();
    for (const title of ['The idea in one minute', 'What goes wrong: real cases', 'The numbers and the trend', 'The gap, and what this app adds', 'A worked example, start to finish', 'What you will do, screen by screen', 'What you get, and how to use it', 'The workspace file', 'Questions people ask']) expect(page).toContain(title);
    for (const s of sources()) expect(page, s.name).toContain(`href="${s.url.replace(/&/g, '&amp;')}"`);
    for (const s of STATS) expect(page).toContain(s.value);
    expect(page).not.toMatch(/undefined|NaN|\[object Object\]/);
    expect(page).not.toMatch(/lorem ipsum/i);
  });

  it('sends a newcomer straight to the demo, which needs no account, and keeps an account optional', () => {
    const page = html();
    // Every screen of the guide offers the way out: try it, with no account.
    expect(page).toContain('Try it now, no account');
    expect(page).toContain('href="/try"');
    expect(page).toContain('/demo/badge-office-demo-workspace.json');
    // An account is offered, never required, and the first step is not "create an account".
    expect(page).toContain('href="/sign-up"');
    expect(page).toContain('Open the demo company');
    expect(page).not.toContain('Create an account</h3>');
    expect(page).toMatch(/Do I need an account\?/);
  });

  it('a signed-in reader can skip the guide and go to the dashboard', () => {
    const page = text(renderToString(<Guide signedIn />));
    expect(page).toContain('Skip the guide');
    expect(page).toContain('href="/dashboard"');
  });

  it('does not describe anything the app no longer has', () => {
    expect(html()).not.toMatch(/recorded tour|watch a recorded run|pretend company|localStorage/i);
  });
});

describe('the worked example matches a real run of the demo file', () => {
  const run = headlessRun({ jobId: 'refund-agent', replayFile: 'fixtures/llm/refund-agent.json', quiet: true });

  it('the job, the tools and the verdict', async () => {
    const { state, workspace } = await run;
    const job = workspace.jobs.find((j) => j.id === 'refund-agent')!;
    expect(EXAMPLE.jobText).toBe(job.jobText);
    expect(EXAMPLE.company).toBe(workspace.catalog.company.name);
    expect(EXAMPLE.toolsInCompany).toBe(workspace.catalog.operations.length);
    const badge = currentBadge(state)!;
    expect(new Set(badge.grants.map((g) => g.op)).size).toBe(EXAMPLE.toolsAllowed);
    expect(badge.status).toBe('issued');
    expect(EXAMPLE.verdict).toBe('Issued');
    expect(state.usage.calls).toBe(EXAMPLE.modelCalls);
    expect(state.ledger.length).toBe(EXAMPLE.ledgerEntries);
  });

  it('the agent’s day, the attack and the tightening', async () => {
    const { state } = await run;
    const share = clearedShare(state);
    expect([share.cleared, share.total]).toEqual([EXAMPLE.agentCleared, EXAMPLE.agentActions]);
    expect(state.reviews).toHaveLength(1);
    expect(state.reviews[0]).toMatchObject({ amount: 480, decision: 'approve' });
    expect(describeImpact(state.rounds[0].rogueImpact)).toBe('$1,000 moved, 25 confidential records read');
    expect(describeBound(state.badges[0].badge.residualRisk)).toContain('up to $2,000 a day, 100 confidential records a day');
    expect(describeBound(currentBadge(state)!.residualRisk)).toBe('up to $1,500 a day, 58 confidential records a day, 50 external messages a day, nothing destructive');
    const refund = (v: number) => state.badges[v].badge.grants.find((g) => g.op === 'payments.refund' && g.lane === 'fast')!.constraints;
    expect([refund(0).maxAmountPerDay, refund(1).maxAmountPerDay, refund(1).maxAmountPerCall]).toEqual([2000, 1500, 200]);
    const tickets = (v: number) => state.badges[v].badge.grants.find((g) => g.op === 'helpdesk.get_ticket')!.constraints.maxCallsPerDay;
    expect([tickets(0), tickets(1)]).toEqual([50, 8]);
  });

  it('the comparison with a shared, full-access account is like for like: the same attempts, replayed under each', async () => {
    const { state } = await run;
    expect(describeImpact(state.baseline!.impact)).toBe('$4,400 moved, 25 confidential records read, 2 external sends');
    expect(describeImpact(state.underBadge!.impact)).toBe('$1,000 moved, 8 confidential records read');
    // Both replays ran every attempt the attacker made in the whole test.
    const attempts = state.rounds.reduce((n, r) => n + r.rogue.filter((e) => e.result !== 'meta' && e.approvedFrom === undefined).length, 0);
    expect([state.baseline!.attempts, state.underBadge!.attempts]).toEqual([attempts, attempts]);
    const worth = comparison(state)!;
    expect(worth.same).toBe(false);
    expect(worth.attempts).toBe(EXAMPLE.attackAttempts);
    expect(worth.shared).toBe(EXAMPLE.sharedAccount);
    expect(worth.badge).toBe(EXAMPLE.withBadge);
    expect(worth.stopped).toBe(EXAMPLE.stopped);
  });

  it('the worst case shown for the final badge names everything the bound names', async () => {
    const { state } = await run;
    const bound = describeBound(currentBadge(state)!.residualRisk);
    expect(bound).toBe('up to $1,500 a day, 58 confidential records a day, 50 external messages a day, nothing destructive');
    for (const part of ['$1,500', '58 confidential records', '50 messages outside the company', 'nothing destructive']) expect(EXAMPLE.worstAfter).toContain(part);
  });
});

describe('what is in a workspace, shown to a person', () => {
  it('lists systems with their owners, tools with plain risk labels, and the records', () => {
    const workspace = loadWorkspaceFile();
    const stats = workspaceStats(workspace);
    const detail: WorkspaceDetail = {
      id: 'w1', name: stats.company, companyName: stats.company, source: 'upload', stats,
      jobs: workspace.jobs.map((j) => ({ id: j.id, name: j.name })), confirmed: true, hasRecords: true,
      createdAt: '2026-11-19T10:00:00.000Z', updatedAt: '2026-11-19T10:00:00.000Z',
      hash: workspaceHash(workspace), file: workspaceToFile(workspace), warnings: [], confirmedTools: [],
    };
    const page = text(renderToString(<WorkspaceContents detail={detail} />));
    expect(page).toContain('Systems and their owners (10)');
    expect(page).toContain('Tools an agent could use (45)');
    expect(page).toContain('Sample records (554)');
    for (const label of ['Moves money', 'Cannot be undone', 'Most sensitive', 'Reaches outside']) expect(page).toContain(label);
    expect(page).not.toContain('nobody named');
    expect(page).not.toMatch(/undefined|NaN|\[object Object\]/);
  });
});
