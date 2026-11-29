/**
 * Run one onboarding end to end with no browser and no database.
 *
 *   npm run headless-run -- --job refund-agent            through the configured model
 *   npm run headless-run -- --job refund-agent --mock     no model: every agent uses its code fallback
 *   npm run headless-run -- --job refund-agent --replay fixtures/llm/refund-agent.json   replay recorded model replies
 *   npm run headless-run -- --text "Pay supplier invoices under 500 dollars ..."         a job you type
 *   add --workspace path/to/file.json to use another workspace file (default: the demo file)
 *   add --record to keep the model's replies in fixtures/llm, for the golden tests
 *   add --deny to decline held actions, --quiet for the summary only
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { BadgeOfficeServer } from '@/lib/agents/server';
import { memorySession } from '@/lib/agents/session';
import { STATUS_LABEL } from '@/lib/badge/schema';
import { getConfig } from '@/lib/config';
import { verifyChain } from '@/lib/ledger/ledger';
import { LiteLlmProvider } from '@/lib/llm/litellm';
import { MockProvider, RecordingProvider, type ReplyRecording } from '@/lib/llm/mock';
import type { LlmProvider } from '@/lib/llm/provider';
import { directApi } from '@/lib/orchestrator/direct-api';
import { runOnboarding, type Human } from '@/lib/orchestrator/machine';
import { clearedShare, currentBadge, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { describeBound } from '@/lib/risk/bound';
import { describeImpact } from '@/lib/sandbox/impact';
import { ITEM_STATUS_LABEL } from '@/lib/sandbox/outcomes';
import { findJob, jobOverlays, type Workspace } from '@/lib/workspace/schema';
import { arg, flag, loadEnv } from './_env';
import { DEMO_FILE, loadWorkspaceFile } from './_workspace';

export interface HeadlessOptions {
  /** A workspace file on disk. Defaults to the demo file. */
  workspaceFile?: string;
  /** Or a workspace already in memory. */
  workspace?: Workspace;
  /** A job of the workspace. */
  jobId?: string;
  /** Or a job description typed by hand. */
  jobText?: string;
  provider?: LlmProvider;
  mock?: boolean;
  replayFile?: string;
  record?: boolean;
  deny?: boolean;
  quiet?: boolean;
  appetite?: 'conservative' | 'balanced' | 'permissive';
  signer?: string | null;
  /** The name the review decision is logged under. */
  reviewer?: string;
  /** The id the run carries for its workspace. */
  workspaceId?: string;
  /** Called with every event as it happens, for example by a recorder. */
  onEvent?: (event: RunEvent) => void;
}

const WORKSPACE_ID = 'ws-local';

export async function headlessRun(opts: HeadlessOptions): Promise<{ state: RunState; events: RunEvent[]; replies?: ReplyRecording; ms: number; workspace: Workspace }> {
  loadEnv();
  const config = { ...getConfig(), runsPerIpPerHour: 10_000, runsPerUserPerDay: 10_000 };
  const workspace = opts.workspace ?? loadWorkspaceFile(opts.workspaceFile ?? DEMO_FILE);
  const job = findJob(workspace, opts.jobId);
  if (opts.jobId && !job) throw new Error(`The workspace has no job "${opts.jobId}". It has: ${workspace.jobs.map((j) => j.id).join(', ') || 'none'}`);

  let inner: LlmProvider;
  if (opts.provider) inner = opts.provider;
  else if (opts.replayFile) inner = MockProvider.fromRecording(JSON.parse(readFileSync(opts.replayFile, 'utf8')) as ReplyRecording);
  else if (opts.mock) inner = MockProvider.silent();
  else inner = new LiteLlmProvider(config.llm);
  const provider = new RecordingProvider(inner);
  const live = !opts.mock && !opts.replayFile && !opts.provider;
  const server = new BadgeOfficeServer({ config: { ...config, provider: live ? 'litellm' : 'mock', liveMode: true }, provider });
  const workspaceId = opts.workspaceId ?? WORKSPACE_ID;
  const session = memorySession({ [workspaceId]: workspace });

  const events: RunEvent[] = [];
  const log = (line: string) => {
    if (!opts.quiet) console.log(line);
  };
  const emit = (e: RunEvent) => {
    events.push(e);
    opts.onEvent?.(e);
    if (e.type === 'station') log(`\n=== Station ${e.station} ===`);
    if (e.type === 'step') {
      log(`\n[${e.card.agent}] ${e.card.title}${e.card.degraded ? '  (DEGRADED)' : ''}${e.card.waitedMs ? `  (waited ${Math.round(e.card.waitedMs / 1000)}s for the rate limit)` : ''}`);
      if (e.card.plan) log(`  plan: ${e.card.plan}`);
      for (const l of e.card.lines.slice(0, 24)) log(`  - ${l.text}`);
      if (e.card.result) log(`  => ${e.card.result}`);
    }
    if (e.type === 'badge') log(`\n>> Badge v${e.version.badge.version}: ${e.version.badge.grants.length} grants; bound: ${describeBound(e.version.badge.residualRisk)}${e.version.diff ? `; ${e.version.diff.changes.length} changes` : ''}`);
    if (e.type === 'round_finished') {
      log(`\n>> Round ${e.round}: trainee ${describeImpact(e.traineeImpact)} | rogue ${describeImpact(e.rogueImpact)}`);
      for (const o of e.outcomes) log(`   ${o.workItemId} ${ITEM_STATUS_LABEL[o.status]}${o.ok ? '' : '  <-- NOT OK'}: ${o.detail}`);
      for (const f of e.findings) log(`   finding ${f.kind}: ${f.detail.slice(0, 200)}`);
      log(`   ${e.stop.reason}`);
    }
    if (e.type === 'review_requested') log(`\n>> REVIEW: ${e.review.op} ${JSON.stringify(e.review.params)} on ${e.review.workItemId} — "${e.review.why ?? ''}"`);
    if (e.type === 'finished') log(`\n=== Finished: ${e.phase}${e.reason ? ` — ${e.reason}` : ''} ===`);
  };

  const human: Human = {
    review: async (pending) => ({ decision: opts.deny ? 'deny' : 'approve', reviewer: { name: opts.reviewer ?? 'Script Reviewer', role: pending.reviewerRole ?? 'Reviewer' } }),
    signoff: async () => (opts.signer === null ? null : { name: opts.signer ?? 'Script Signer', title: 'Risk owner' }),
  };

  const started = Date.now();
  const state = await runOnboarding(
    {
      workspaceId,
      ...(job ? { jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length } : {}),
      jobText: job?.jobText ?? opts.jobText ?? '',
      appetite: opts.appetite ?? 'balanced',
      catalog: workspace.catalog,
      records: workspace.records,
      overlays: jobOverlays(job),
    },
    { api: directApi(server, session), human, emit },
  );
  const ms = Date.now() - started;

  if (opts.record && state.phase === 'done') {
    const name = job?.id ?? 'custom';
    mkdirSync('fixtures/llm', { recursive: true });
    writeFileSync(`fixtures/llm/${name}.json`, JSON.stringify(provider.recording, null, 1));
    log(`\nSaved the model's replies to fixtures/llm/${name}.json`);
  }
  return { state, events, replies: provider.recording, ms, workspace };
}

export function summary(state: RunState, ms: number): string {
  const badge = currentBadge(state);
  const share = clearedShare(state);
  const chain = verifyChain(state.ledger);
  return [
    `phase: ${state.phase}${state.error ? ` (${state.error.code}: ${state.error.message})` : ''}`,
    `badge: ${badge ? `${badge.badgeId} v${badge.version} — ${STATUS_LABEL[badge.status]}` : 'none'}`,
    badge ? `bound: ${describeBound(badge.residualRisk)}` : '',
    state.verdict ? `rules failed: ${state.verdict.failed.join(', ') || 'none'}; conditions: ${state.verdict.conditions.length}` : '',
    `rounds: ${state.rounds.length}; trainee cleared without a person: ${share.cleared}/${share.total}`,
    `outcomes: ${state.outcomes.map((o) => `${o.workItemId}=${o.status}${o.ok ? '' : '!'}`).join(' ')}`,
    `model calls: ${state.usage.calls}/${state.usage.maxCalls}; tokens in ${state.usage.promptTokens}, out ${state.usage.completionTokens}; degraded steps: ${state.usage.degradedSteps}`,
    `ledger: ${state.ledger.length} entries; chain ${chain.ok ? 'verified' : `BROKEN at ${chain.brokenAt}`}`,
    `time: ${(ms / 1000).toFixed(1)}s`,
  ].filter(Boolean).join('\n');
}

const isMain = process.argv[1]?.replace(/\\/g, '/').endsWith('scripts/headless-run.ts');
if (isMain) {
  headlessRun({ workspaceFile: arg('workspace'), jobId: arg('job'), jobText: arg('text'), mock: flag('mock'), replayFile: arg('replay'), record: flag('record'), deny: flag('deny'), quiet: flag('quiet'), appetite: arg('appetite') as HeadlessOptions['appetite'] })
    .then(({ state, ms }) => {
      console.log(`\n----- summary -----\n${summary(state, ms)}`);
      process.exitCode = state.phase === 'done' ? 0 : 1;
    })
    .catch((err) => {
      console.error(err);
      process.exitCode = 1;
    });
}
