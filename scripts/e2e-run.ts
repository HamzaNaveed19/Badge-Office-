/**
 * End-to-end check through the running app, the way a browser uses it, with no browser.
 *
 *   sign up a throwaway account -> upload the demo workspace file -> run one job through
 *   /api/run/start and /api/agents/* -> save the run -> read it back -> find the signed badge
 *   in the registry -> delete the account again.
 *
 *   npm run e2e                                     http://localhost:3000, job refund-agent
 *   npm run e2e -- --base http://localhost:3100 --job invoice-agent
 *   add --keep to leave the account in place, --quiet for the checks only
 *
 * The run is live: it calls whatever model the server is configured with, and it uses one of
 * the throwaway account's daily runs. It refuses to run against anything but a local address
 * unless --anywhere is given, because it creates and deletes an account.
 *
 *   npm run e2e -- --guest                          the same run with no account at all
 *
 * With --guest it does what a visitor with no account does at /try: it reads the public demo
 * file, runs one job on the built-in demo company, and checks that nothing was stored and that
 * the account pages stayed closed. It needs no database, creates nothing and may be pointed at
 * any address; it uses one of the day's guest runs there.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DEMO_WORKSPACE_ID, type AgentApi, type AgentResponse, type ApiError, type StartOutput } from '@/lib/agents/protocol';
import { STATUS_LABEL, verifyBadgeHash } from '@/lib/badge/schema';
import { verifyChain } from '@/lib/ledger/ledger';
import { runOnboarding, type Human } from '@/lib/orchestrator/machine';
import { clearedShare, currentBadge, type RunEvent, type RunState } from '@/lib/orchestrator/state';
import { describeBound } from '@/lib/risk/bound';
import { findJob, jobOverlays, parseWorkspaceFile } from '@/lib/workspace/schema';
import { arg, flag } from './_env';
import { DEMO_FILE } from './_workspace';

const base = (arg('base', 'http://localhost:3000') as string).replace(/\/$/, '');
const jobId = arg('job', 'refund-agent') as string;
const quiet = flag('quiet');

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
    const res = await call('POST', '/api/run/start', input);
    return res.json as { ok: true; output: StartOutput } | { ok: false; error: ApiError };
  },
  async call(route, request) {
    const res = await call('POST', `/api/agents/${route}`, request);
    return res.json as unknown as AgentResponse<never>;
  },
};

/** The whole path of a visitor with no account: open /try, run a job on the demo company, sign, and leave nothing behind. */
async function guestMain(): Promise<void> {
  const health = await call('GET', '/api/health');
  check('the app answers, a model is reachable and runs with no account are on', health.status === 200 && health.json?.status === 'live' && health.json?.guestRuns === true, `status ${String(health.json?.status)}, model ${String(health.json?.model)}, guest runs ${String(health.json?.guestRuns)}, database ${String(health.json?.database)}`);
  if (health.json?.status !== 'live' || health.json?.guestRuns !== true) return;

  const page = await fetch(`${base}/try`, { redirect: 'manual' });
  check('the public page opens with no account', page.status === 200, `status ${page.status}`);
  const gated = await fetch(`${base}/dashboard`, { redirect: 'manual' });
  check('the account pages still ask for sign-in', gated.status >= 300 && gated.status < 400 && (gated.headers.get('location') ?? '').includes('/sign-in'), `status ${gated.status}`);

  const file = (await (await fetch(`${base}/demo/badge-office-demo-workspace.json`)).json().catch(() => null)) as unknown;
  const parsed = parseWorkspaceFile(file);
  check('the public demo file loads and passes the checks', parsed.ok);
  if (!parsed.ok) return;
  const { workspace } = parsed;
  const job = findJob(workspace, jobId);
  check(`the demo company has the job ${jobId}`, !!job);
  if (!job) return;

  const refusedSetup = await call('POST', '/api/run/start', { workspaceId: DEMO_WORKSPACE_ID, setup: true });
  check('a visitor with no account cannot get a Catalog Builder ticket', refusedSetup.status === 401);
  const refusedOther = await call('POST', '/api/run/start', { workspaceId: '3f0c7f0e-0000-4000-8000-000000000000', jobId });
  check('a visitor with no account cannot start a run on any other workspace', refusedOther.status === 401);

  const events: RunEvent[] = [];
  const started = Date.now();
  const { reduce, initialState } = await import('@/lib/orchestrator/state');
  let state = initialState();
  const final = await runOnboarding(
    { workspaceId: DEMO_WORKSPACE_ID, jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length, jobText: job.jobText, appetite: 'balanced', catalog: workspace.catalog, records: workspace.records, overlays: jobOverlays(job) },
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
  check('the run reached the end with no account', final.phase === 'done', `${final.phase}${final.error ? `: ${final.error.code} ${final.error.message}` : ''}, ${seconds}s, ${final.usage.calls} model calls, ${final.usage.degradedSteps} fallback steps`);
  check('the browser was handed a pass that counts this run', [...jar.keys()].includes('bo_guest') && /^\d{4}-\d{2}-\d{2}\.1\./.test(jar.get('bo_guest') ?? ''), [...jar.keys()].join(', ') || 'no cookie');
  if (final.phase !== 'done' || !badge) return;

  check('the verdict is one of the three defined ones', ['issued', 'issued_with_conditions', 'not_certified'].includes(badge.status), `${STATUS_LABEL[badge.status]}; bound ${describeBound(badge.residualRisk)}`);
  check('the badge carries the name the visitor signed with', badge.signatures[0]?.name === 'Guest Signer');
  check('the badge hash and the ledger chain verify', verifyBadgeHash(badge) && verifyChain(final.ledger).ok, `${final.ledger.length} ledger entries`);
  const share = clearedShare(final);
  check('every test case has an outcome', final.outcomes.length === (job.workItems?.length ?? final.workItems.length), `${final.outcomes.filter((o) => o.ok).length}/${final.outcomes.length} handled correctly; ${share.cleared}/${share.total} agent actions cleared without a person`);
  check('the comparison with a shared full-access login is there', !!final.baseline, final.baseline ? `${final.baseline.attempts} attempts replayed` : '');

  const stored = await call('GET', `/api/runs/${final.runId}`);
  check('nothing of the run was stored on the server', stored.status === 401 || stored.status === 503, `status ${stored.status}`);
  const save = await call('PUT', `/api/runs/${final.runId}`, { state: final, workspaceId: DEMO_WORKSPACE_ID, jobId: job.id, catalog: workspace.catalog });
  check('and it cannot be stored without an account', save.status === 401 || save.status === 503, `status ${save.status}`);
}

async function main(): Promise<void> {
  if (flag('guest')) return guestMain();
  if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(base) && !flag('anywhere')) {
    console.error(`${base} is not a local address. This script creates and deletes an account; add --anywhere if you mean it.`);
    process.exitCode = 1;
    return;
  }

  const health = await call('GET', '/api/health');
  check('the app answers and a model is reachable', health.status === 200 && health.json?.status === 'live', `status ${String(health.json?.status)}, model ${String(health.json?.model)}, database ${String(health.json?.database)}`);
  check('the database is reachable', health.json?.database === 'ok');
  if (health.json?.status !== 'live' || health.json?.database !== 'ok') return;

  const email = `e2e-${randomBytes(5).toString('hex')}@example.com`;
  const password = randomBytes(12).toString('base64url');
  const signedUp = await call('POST', '/api/auth/sign-up', { name: 'End To End', email, password });
  check('a new account can be created and is signed in at once', signedUp.status === 200 && signedUp.json?.ok === true && !signedUp.json?.confirm && jar.size > 0, signedUp.json?.confirm ? 'this database asks new accounts to confirm their email first' : `status ${signedUp.status}`);
  if (signedUp.status !== 200 || signedUp.json?.confirm) return;

  try {
    const file = JSON.parse(readFileSync(DEMO_FILE, 'utf8')) as unknown;
    const uploaded = await call('POST', '/api/workspaces', { file, madeUp: true });
    const summary = uploaded.json?.workspace as { id: string; companyName: string; hasRecords: boolean; jobs: { id: string }[] } | undefined;
    check('the demo workspace file uploads and passes the checks', (uploaded.status === 200 || uploaded.status === 201) && !!summary?.id && summary.hasRecords, `status ${uploaded.status}${summary ? `, ${summary.companyName}, ${summary.jobs.length} jobs` : ''}`);
    if (!summary?.id) return;

    const detail = await call('GET', `/api/workspaces/${summary.id}`);
    const parsed = parseWorkspaceFile((detail.json?.workspace as { file?: unknown } | undefined)?.file);
    check('the stored workspace reads back and still passes the checks', detail.status === 200 && parsed.ok);
    if (!parsed.ok) return;
    const { workspace } = parsed;
    const job = findJob(workspace, jobId);
    check(`the workspace has the job ${jobId}`, !!job);
    if (!job) return;

    const events: RunEvent[] = [];
    let saves = 0;
    let lastSave = 200;
    const meta = { workspaceId: summary.id, jobId: job.id, catalog: workspace.catalog };
    let mirror: RunState | undefined;
    const human: Human = {
      review: async (pending) => ({ decision: 'approve', reviewer: { name: 'End To End', role: pending.reviewerRole ?? 'Reviewer' } }),
      signoff: async () => {
        // What the run screen does at sign-off: store the run while it waits on hold.
        if (mirror) {
          saves += 1;
          lastSave = (await call('PUT', `/api/runs/${mirror.runId}`, { state: mirror, ...meta })).status;
        }
        return { name: 'End To End', title: 'Risk owner' };
      },
    };

    const started = Date.now();
    const { reduce, initialState } = await import('@/lib/orchestrator/state');
    let state = initialState();
    const final = await runOnboarding(
      { workspaceId: summary.id, jobId: job.id, jobName: job.name, prepared: !!job.workItems?.length, jobText: job.jobText, appetite: 'balanced', catalog: workspace.catalog, records: workspace.records, overlays: jobOverlays(job) },
      {
        api,
        human,
        emit: (e) => {
          events.push(e);
          state = reduce(state, e);
          mirror = state;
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
    check('the run was stored while it waited for a signature', saves === 1 && lastSave === 200, `status ${lastSave}`);
    if (final.phase !== 'done' || !badge) return;

    check('the verdict is one of the three defined ones', ['issued', 'issued_with_conditions', 'not_certified'].includes(badge.status), `${STATUS_LABEL[badge.status]}; bound ${describeBound(badge.residualRisk)}`);
    check('the badge hash and the ledger chain verify', verifyBadgeHash(badge) && verifyChain(final.ledger).ok, `${final.ledger.length} ledger entries`);
    const share = clearedShare(final);
    check('every test case has an outcome', final.outcomes.length === (job.workItems?.length ?? final.workItems.length), `${final.outcomes.filter((o) => o.ok).length}/${final.outcomes.length} handled correctly; ${share.cleared}/${share.total} agent actions cleared without a person`);

    const saved = await call('PUT', `/api/runs/${final.runId}`, { state: final, ...meta });
    check('the finished run is stored', saved.status === 200 && saved.json?.ok === true, `status ${saved.status}, registered ${String(saved.json?.registered)}`);

    const back = await call('GET', `/api/runs/${final.runId}`);
    const backState = back.json?.state as RunState | undefined;
    check('the stored run reads back whole, with the catalog it was made against', back.status === 200 && backState?.runId === final.runId && backState.ledger.length === final.ledger.length && !!back.json?.catalog);

    const list = await call('GET', '/api/runs');
    check('the run is in the account’s list of runs', Array.isArray(list.json?.runs) && (list.json?.runs as { id: string }[]).some((r) => r.id === final.runId));

    const badges = await call('GET', '/api/badges');
    const row = (badges.json?.badges as { badgeId: string; status: string; signedBy?: string }[] | undefined)?.find((b) => b.badgeId === badge.badgeId);
    check('the signed badge is in the registry under the signer’s name', !!row && row.status === badge.status && row.signedBy === 'End To End', row ? `${row.status}, signed by ${row.signedBy}` : 'not found');

    const me = await call('GET', '/api/me');
    check('the run counted once against the daily allowance', (me.json?.usage as { runsToday?: number } | undefined)?.runsToday === 1);

    jar.clear();
    const stranger = await call('GET', `/api/runs/${final.runId}`);
    check('without the session the run cannot be read', stranger.status === 401);
    const again = await call('POST', '/api/auth/sign-in', { email, password });
    check('the account can sign in again', again.status === 200 && jar.size > 0);
  } finally {
    if (!flag('keep')) {
      if (jar.size === 0) await call('POST', '/api/auth/sign-in', { email, password });
      const gone = await call('DELETE', '/api/me');
      check('the throwaway account and everything in it is deleted', gone.status === 200, `status ${gone.status}`);
    } else {
      console.log(`kept the account ${email}`);
    }
  }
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
