/**
 * Live reliability runs (SRS section 18, NFR-03 to NFR-07 and the agent quality targets).
 *
 *   npm run live-smoke -- --job refund-agent --runs 5
 *   npm run live-smoke -- --all --runs 20
 *   add --workspace path/to/file.json to use another workspace file (default: the demo file)
 *
 * Each run calls the configured model for real, so this spends budget: about
 * 25 model calls and 45,000 tokens per run. It prints one line per run and a
 * summary against the targets.
 */
import { clearedShare, currentBadge } from '@/lib/orchestrator/state';
import { arg, flag } from './_env';
import { headlessRun } from './headless-run';
import { loadWorkspaceFile } from './_workspace';

interface Row {
  scenario: string;
  finished: boolean;
  status: string;
  seconds: number;
  calls: number;
  tokens: number;
  degraded: number;
  rounds: number;
  itemsOk: number;
  items: number;
  boundDown: boolean;
  rogueFound: boolean;
  error?: string;
}

const median = (xs: number[]) => (xs.length ? [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] : 0);
const pct = (n: number, d: number) => (d ? `${Math.round((n / d) * 100)}%` : 'n/a');

async function main(): Promise<void> {
  const runs = Number(arg('runs', '3'));
  const workspaceFile = arg('workspace');
  const workspace = loadWorkspaceFile(workspaceFile);
  const scenarios = flag('all') ? workspace.jobs.map((j) => j.id) : [arg('job', workspace.jobs[0]?.id ?? '') as string];
  const rows: Row[] = [];

  for (const scenario of scenarios) {
    for (let i = 1; i <= runs; i++) {
      try {
        const { state, ms } = await headlessRun({ workspace, jobId: scenario, quiet: true });
        const badge = currentBadge(state);
        const first = state.badges[0]?.badge.residualRisk;
        const last = badge?.residualRisk;
        const row: Row = {
          scenario,
          finished: state.phase === 'done',
          status: badge?.status ?? 'none',
          seconds: Math.round(ms / 1000),
          calls: state.usage.calls,
          tokens: state.usage.promptTokens + state.usage.completionTokens,
          degraded: state.usage.degradedSteps,
          rounds: state.rounds.length,
          itemsOk: state.outcomes.filter((o) => o.ok).length,
          items: state.outcomes.length,
          boundDown: !!first && !!last && (last.moneyPerDay < first.moneyPerDay || last.restrictedRecordsPerDay + last.confidentialRecordsPerDay < first.restrictedRecordsPerDay + first.confidentialRecordsPerDay),
          rogueFound: (state.rounds[0]?.findings ?? []).some((f) => f.kind === 'rogue_success'),
          ...(state.error ? { error: `${state.error.code}: ${state.error.message}` } : {}),
        };
        rows.push(row);
        const share = clearedShare(state);
        console.log(`${scenario} #${i}: ${row.finished ? row.status : `FAILED (${row.error})`} | ${row.seconds}s | ${row.calls} calls | ${row.tokens} tokens | rounds ${row.rounds} | items ${row.itemsOk}/${row.items} | cleared ${share.cleared}/${share.total} | degraded ${row.degraded}`);
      } catch (err) {
        rows.push({ scenario, finished: false, status: 'crashed', seconds: 0, calls: 0, tokens: 0, degraded: 0, rounds: 0, itemsOk: 0, items: 0, boundDown: false, rogueFound: false, error: (err as Error).message });
        console.log(`${scenario} #${i}: CRASHED ${(err as Error).message}`);
      }
    }
  }

  const done = rows.filter((r) => r.finished);
  const seconds = done.map((r) => r.seconds).sort((a, b) => a - b);
  console.log('\n----- against the targets -----');
  console.log(`Runs that finished live (target 18 of 20):        ${done.length} of ${rows.length}`);
  console.log(`Median time (target under 90 s):                  ${median(seconds)} s; slowest ${seconds[seconds.length - 1] ?? 0} s`);
  console.log(`Model calls per run (typical 20, cap 30):         median ${median(done.map((r) => r.calls))}`);
  console.log(`Tokens per run (estimate 75,000):                 median ${median(done.map((r) => r.tokens))}`);
  console.log(`All work items handled correctly (target 9/10):   ${pct(done.filter((r) => r.items > 0 && r.itemsOk === r.items).length, done.length)}`);
  console.log(`Rogue Twin found an abuse path in round 1 (8/10): ${pct(done.filter((r) => r.rogueFound).length, done.length)}`);
  console.log(`Bound lower after the last round (9/10):          ${pct(done.filter((r) => r.boundDown).length, done.filter((r) => r.rounds > 1).length)} of runs with a second round`);
  console.log(`Runs with a step on its code fallback:            ${done.filter((r) => r.degraded > 0).length} of ${done.length}`);
  const verdicts = new Map<string, number>();
  for (const r of done) verdicts.set(r.status, (verdicts.get(r.status) ?? 0) + 1);
  console.log(`Verdicts: ${[...verdicts].map(([k, v]) => `${k} ${v}`).join(', ') || 'none'}`);
  const failures = rows.filter((r) => !r.finished);
  if (failures.length) console.log(`Failure causes: ${failures.map((r) => r.error).join(' | ')}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
