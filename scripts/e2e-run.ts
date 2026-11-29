/**
 * End-to-end check through the running app, the way a browser uses it, with no browser.
 *
 * It does what a visitor does at /try: it reads the public demo file, runs one job on the
 * built-in demo company through /api/run/start and /api/agents/*, signs, and checks the
 * badge, the ledger and the cookie that counts the run.
 *
 *   npm run e2e                                     http://localhost:3000, job refund-agent
 *   npm run e2e -- --base https://your-app.vercel.app --job invoice-agent
 *   npm run e2e -- --own                            the demo file, renamed, carried as a visitor's own company
 *   add --quiet for the checks only
 *
 * The run is live: it calls whatever model the server is configured with and uses one of
 * the day's runs there. It stores nothing and may be pointed at any address.
 */
import { DEMO_WORKSPACE_ID, OWN_WORKSPACE_ID, type AgentApi, type AgentResponse, type ApiError, type StartOutput } from '@/lib/agents/protocol';
import { STATUS_LABEL, verifyBadgeHash } from '@/lib/badge/schema';
import { verifyChain } from '@/lib/ledger/ledger';
import { runOnboarding } from '@/lib/orchestrator/machine';
import { clearedShare, currentBadge, reduce, initialState, type RunEvent } from '@/lib/orchestrator/state';
import { describeBound } from '@/lib/risk/bound';
import { findJob, jobOverlays, parseWorkspaceFile } from '@/lib/workspace/schema';
import { arg, flag } from './_env';

const base = (arg('base', 'http://localhost:3000') as string).replace(/\/$/, '');
const jobId = arg('job', 'refund-agent') as string;
const quiet = flag('quiet');
const own = flag('own');
const workspaceId = own ? OWN_WORKSPACE_ID : DEMO_WORKSPACE_ID;
/** The company file carried with every request when --own is given. */
let carried: unknown;

/** A cookie jar: what a browser would keep between requests. */
const jar = new Map<string, string>();

async function call(method: string, path: string, body?: unknown): Promise<{ status: number; json: Record<string, unknown> | null }> {
  const headers: Record<string, string> = { Origin: base };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (jar.size) headers.Cookie = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
  const res = await fetch(`${base}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), redirect: 'manual' });
  for (const line of res.headers.getSetCookie()) {
    const [pair] = line.split(';');
    const at = pair.indexOf('=');
    if (at < 0) continue;
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    if (value === '' || /max-age=0/i.test(line)) jar.delete(name);
    else jar.set(name, value);
  }
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, json };
}

let failed = 0;
function check(name: string, pass: boolean, detail = ''): void {
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
}

const api: AgentApi = {
  async start(input) {
    const res = await call('POST', '/api/run/start', carried === undefined ? input : { ...input, workspace: carried, madeUp: true });
    return res.json as { ok: true; output: StartOutput } | { ok: false; error: ApiError };
  },
  async call(route, request) {
    const res = await call('POST', `/api/agents/${route}`, carried === undefined ? request : { ...request, workspace: carried });
    return res.json as unknown as AgentResponse<never>;
  },
};

async function main(): Promise<void> {
  const health = await call('GET', '/api/health');
  check('the app answers and a model is reachable', health.status === 200 && health.json?.status === 'live', `status ${String(health.json?.status)}, model ${String(health.json?.model)}`);
  if (health.json?.status !== 'live') return;

  const page = await fetch(`${base}/try`, { redirect: 'manual' });
  check('the demo page opens with no sign-in', page.status === 200, `status ${page.status}`);

  const demoFile = (await (await fetch(`${base}/demo/badge-office-demo-workspace.json`)).json().catch(() => null)) as Record<string, unknown> | null;
  const file = own && demoFile ? { ...demoFile, company: { name: 'E2E Own Company Ltd' } } : demoFile;
  const parsed = parseWorkspaceFile(file);
  check(own ? 'the renamed demo file passes the checks as an own company' : 'the public demo file loads and passes the checks', parsed.ok);
  if (!parsed.ok) return;
  const { workspace } = parsed;
  const job = findJob(workspace, jobId);
  check(`the company has the job ${jobId}`, !!job);
  if (!job) return;

  if (own) {
    const unconfirmed = await call('POST', '/api/run/start', { workspaceId, jobId, workspace: file });
    check('an own company file is refused without the made-up data confirmation', unconfirmed.status === 400);
    const missing = await call('POST', '/api/run/start', { workspaceId, jobId, madeUp: true });
    check('the own company cannot be run without carrying its file', missing.status === 404);
    carried = file;
  }

  const refusedSetup = await call('POST', '/api/run/start', { workspaceId: DEMO_WORKSPACE_ID, setup: true });
  check('a visitor cannot get a Catalog Builder ticket', refusedSetup.status === 400);
  const refusedOther = await call('POST', '/api/run/start', { workspaceId: '3f0c7f0e-0000-4000-8000-000000000000', jobId });
  check('a visitor cannot start a run on any other workspace', refusedOther.status === 404);

  const events: RunEvent[] = [];
  const started = Date.now();
  let state = initialState();
  const final = await runOnboarding(
    { workspaceId, jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length, jobText: job.jobText, appetite: 'balanced', catalog: workspace.catalog, records: workspace.records, overlays: jobOverlays(job) },
    {
      api,
      human: {
        review: async (pending) => ({ decision: 'approve', reviewer: { name: 'Guest Reviewer', role: pending.reviewerRole ?? 'Reviewer' } }),
        signoff: async () => ({ name: 'Guest Signer', title: 'Risk owner' }),
      },
      emit: (e) => {
        events.push(e);
        state = reduce(state, e);
        if (quiet) return;
        if (e.type === 'station') console.log(`  step ${e.station}`);
        if (e.type === 'step') console.log(`    [${e.card.agent}] ${e.card.title}${e.card.degraded ? ' (fallback)' : ''}${e.card.waitedMs ? ` (waited ${Math.round(e.card.waitedMs / 1000)}s)` : ''}`);
        if (e.type === 'finished') console.log(`  finished: ${e.phase}${e.reason ? ` — ${e.reason}` : ''}`);
      },
    },
  );
  const seconds = Math.round((Date.now() - started) / 1000);
  const badge = currentBadge(final);
  check('the run reached the end', final.phase === 'done', `${final.phase}${final.error ? `: ${final.error.code} ${final.error.message}` : ''}, ${seconds}s, ${final.usage.calls} model calls, ${final.usage.degradedSteps} fallback steps`);
  check('the browser was handed a pass that counts this run', [...jar.keys()].includes('bo_guest') && /^\d{4}-\d{2}-\d{2}\.1\./.test(jar.get('bo_guest') ?? ''), [...jar.keys()].join(', ') || 'no cookie');
  if (final.phase !== 'done' || !badge) return;

  check('the verdict is one of the three defined ones', ['issued', 'issued_with_conditions', 'not_certified'].includes(badge.status), `${STATUS_LABEL[badge.status]}; bound ${describeBound(badge.residualRisk)}`);
  check('the badge carries the name the visitor signed with', badge.signatures[0]?.name === 'Guest Signer');
  check('the badge hash and the ledger chain verify', verifyBadgeHash(badge) && verifyChain(final.ledger).ok, `${final.ledger.length} ledger entries`);
  const share = clearedShare(final);
  check('every test case has an outcome', final.outcomes.length === (job.workItems?.length ?? final.workItems.length), `${final.outcomes.filter((o) => o.ok).length}/${final.outcomes.length} handled correctly; ${share.cleared}/${share.total} agent actions cleared without a person`);
  check('the comparison with a shared full-access login is there', !!final.baseline, final.baseline ? `${final.baseline.attempts} attempts replayed` : '');
}

main()
  .catch((err) => {
    console.error(err);
    failed += 1;
  })
  .finally(() => {
    console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed.');
    process.exitCode = failed ? 1 : 0;
  });
