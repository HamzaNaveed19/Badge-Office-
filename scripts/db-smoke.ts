/**
 * Proves the database rules on the LOCAL Supabase stack: each user reaches only
 * their own rows, the anonymous role reaches nothing, the daily allowance
 * cannot be erased, and closing an account removes its data.
 *
 *   npm run db:smoke                                  database rules only
 *   npm run db:smoke -- --http http://localhost:3000  also the app's routes, forms and reset email (needs `npm run dev`)
 *
 * It creates throwaway accounts and deletes them again. It refuses to run
 * against anything but a local address.
 */
import { randomBytes } from 'node:crypto';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { assembleBadge, numberGrants } from '@/lib/badge/baseline';
import { sealBadge } from '@/lib/badge/schema';
import { makeSignature } from '@/lib/badge/statement';
import { getConfig, hasDatabase } from '@/lib/config';
import { deleteAccount, getProfile, insertWorkspace, listWorkspaces, logRunStart, runWasStarted, runsToday, saveRun } from '@/lib/db/repo';
import { appendEntry } from '@/lib/ledger/ledger';
import { initialState, type RunState } from '@/lib/orchestrator/state';
import { parseWorkspaceFile } from '@/lib/workspace/schema';
import { arg, flag, loadEnv } from './_env';

const TINY_WORKSPACE = {
  format: 'badge-office.workspace/v1',
  about: 'A minimal file used by the database smoke test.',
  company: { name: 'Smoke Test Co.', domain: 'smoke.example' },
  systems: [{ id: 'helpdesk', name: 'Helpdesk', ownerRole: 'Support Lead', dataOwnerRole: 'Support Lead' }],
  tools: [
    { id: 'helpdesk.read_ticket', system: 'helpdesk', description: 'Read one ticket', class: 'read', resource: 'tickets', sensitivity: 'internal', reversible: true, external: false, bulk: false, params: [{ name: 'ticketId', type: 'string', kind: 'id', ref: 'tickets', required: true }] },
  ],
  people: [{ role: 'Support Lead', name: 'Sample Person' }],
  records: { tickets: [{ id: 'T-1', subject: 'Parcel late', status: 'open' }] },
};

let failed = 0;
const check = (name: string, pass: boolean, detail = '') => {
  if (!pass) failed += 1;
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail && !pass ? `  (${detail})` : ''}`);
};

const rows = (res: { data: unknown[] | null }) => (res.data ?? []).length;

function runState(runId: string): RunState {
  const state = { ...initialState(), runId, phase: 'running' as const, jobText: 'Answer support tickets for the smoke test.', companyName: 'Smoke Test Co.', startedAt: new Date().toISOString() };
  const ledger = appendEntry([], { ts: new Date().toISOString(), kind: 'state_change', actor: { type: 'system', id: 'smoke', name: 'Smoke test' }, output: { summary: 'Run started', full: 'Run started' } }, runId);
  return { ...state, ledger };
}

async function databaseChecks(url: string, key: string): Promise<void> {
  const client = (): SupabaseClient => createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const password = `smoke-${randomBytes(9).toString('hex')}`;
  const emailA = `smoke-a-${stamp}@example.test`;
  const emailB = `smoke-b-${stamp}@example.test`;

  // ---------- the anonymous role ----------
  const anon = client();
  for (const table of ['profiles', 'workspaces', 'runs', 'badges', 'run_starts']) {
    const res = await anon.from(table).select('*').limit(1);
    check(`anonymous cannot read ${table}`, !!res.error || rows(res) === 0);
  }
  const anonInsert = await anon.from('workspaces').insert({ name: 'x', company_name: 'x', content: {}, content_hash: 'x', stats: {} });
  check('anonymous cannot insert a workspace', !!anonInsert.error);
  const anonRpc = await anon.rpc('delete_my_account');
  check('anonymous cannot call delete_my_account', !!anonRpc.error);

  // ---------- the daily count of runs with no account ----------
  // The anonymous role may call the two counting functions and nothing else about that table.
  const today = new Date().toISOString().slice(0, 10);
  const table = await anon.from('guest_run_days').select('*').limit(1);
  check('anonymous cannot read the guest count table', !!table.error || rows(table) === 0);
  const tableWrite = await anon.from('guest_run_days').insert({ day: today, runs: 1 });
  check('anonymous cannot write the guest count table', !!tableWrite.error);
  const before = await anon.rpc('guest_runs_on', { p_day: today });
  check('anonymous can ask how many no-account runs started today', !before.error && typeof before.data === 'number', before.error?.message);
  const added = await anon.rpc('guest_run_started', { p_day: today });
  check('counting one more returns the new count', !added.error && added.data === (before.data as number) + 1, added.error?.message ?? `${String(before.data)} -> ${String(added.data)}`);
  const after = await anon.rpc('guest_runs_on', { p_day: today });
  check('and the count reads back', after.data === added.data);
  const farDay = await anon.rpc('guest_run_started', { p_day: '2020-01-01' });
  check('a day long past is refused, so the table cannot be filled with other dates', !!farDay.error);
  const future = await anon.rpc('guest_run_started', { p_day: '2999-01-01' });
  check('and so is a day in the future', !!future.error);

  // ---------- two accounts ----------
  const a = client();
  const b = client();
  const upA = await a.auth.signUp({ email: emailA, password, options: { data: { full_name: 'Smoke A' } } });
  const upB = await b.auth.signUp({ email: emailB, password, options: { data: { full_name: 'Smoke B' } } });
  const idA = upA.data.user?.id ?? '';
  const idB = upB.data.user?.id ?? '';
  check('two accounts sign up and get a session', !!upA.data.session && !!upB.data.session, upA.error?.message ?? upB.error?.message ?? 'no session: is email confirmation on?');
  if (!upA.data.session || !upB.data.session) return;

  const profile = await getProfile(a, idA);
  check('a profile row is created with the account', profile.fullName === 'Smoke A', JSON.stringify(profile));
  check('B cannot read A\'s profile', rows(await b.from('profiles').select('id').eq('id', idA)) === 0);

  // ---------- A's own rows ----------
  const parsed = parseWorkspaceFile(TINY_WORKSPACE);
  check('the sample workspace file passes the checks', parsed.ok, parsed.ok ? '' : parsed.errors.join('; '));
  if (!parsed.ok) return;
  const ws = await insertWorkspace(a, idA, { name: 'Smoke workspace', source: 'upload', workspace: parsed.workspace, confirmed: [] });
  check('A stores a workspace', !!ws.id && ws.hasRecords && ws.confirmed && ws.stats.records === 1);
  check('A lists the workspace', (await listWorkspaces(a)).some((w) => w.id === ws.id));

  const runId = `run_${randomBytes(8).toString('hex')}`;
  check('a run that was never started is not known', !(await runWasStarted(a, runId)).started);
  await logRunStart(a, idA, runId, ws.id);
  check('A logs a run start and it counts', (await runsToday(a)) === 1 && (await runWasStarted(a, runId)).workspaceId === ws.id);
  const saved = await saveRun(a, idA, { state: runState(runId), workspaceId: ws.id, catalog: parsed.workspace.catalog });
  check('A stores a run', saved !== 'conflict' && saved.id === runId && saved.phase === 'running');
  const again = await saveRun(a, idA, { state: { ...runState(runId), phase: 'done' } });
  check('A stores the same run again and keeps its workspace link', again !== 'conflict' && again.phase === 'done' && again.workspaceId === ws.id);
  const badgeIns = await a.from('badges').insert({ badge_id: 'bdg_smoke', run_id: runId, workspace_id: ws.id, status: 'issued', hash: 'h', badge: { badgeId: 'bdg_smoke' } }).select('id');
  check('A stores a badge', !badgeIns.error && rows(badgeIns) === 1, badgeIns.error?.message);

  // ---------- B against A's rows ----------
  check('B cannot read A\'s workspace', rows(await b.from('workspaces').select('id').eq('id', ws.id)) === 0);
  check('B cannot read A\'s run', rows(await b.from('runs').select('id').eq('id', runId)) === 0);
  check('B cannot read A\'s badge', rows(await b.from('badges').select('id').eq('badge_id', 'bdg_smoke')) === 0);
  check('B cannot read A\'s run starts', rows(await b.from('run_starts').select('id').eq('run_id', runId)) === 0);
  check('B cannot rename A\'s workspace', rows(await b.from('workspaces').update({ name: 'taken' }).eq('id', ws.id).select('id')) === 0);
  check('B cannot delete A\'s workspace', rows(await b.from('workspaces').delete().eq('id', ws.id).select('id')) === 0);
  check('B cannot delete A\'s run', rows(await b.from('runs').delete().eq('id', runId).select('id')) === 0);
  check('B cannot delete A\'s badge', rows(await b.from('badges').delete().eq('badge_id', 'bdg_smoke').select('id')) === 0);
  const forged = await b.from('workspaces').insert({ user_id: idA, name: 'forged', company_name: 'x', content: {}, content_hash: 'x', stats: {} });
  check('B cannot insert a workspace owned by A', !!forged.error);
  check('B cannot overwrite A\'s run by reusing its id', (await saveRun(b, idB, { state: runState(runId) })) === 'conflict');
  check('A\'s workspace is unchanged', (await listWorkspaces(a)).find((w) => w.id === ws.id)?.name === 'Smoke workspace');
  const forgedStart = await b.from('run_starts').insert({ user_id: idA, run_id: runId });
  check('B cannot log a run start for A', !!forgedStart.error);

  // ---------- the daily allowance cannot be erased ----------
  const del = await a.from('run_starts').delete().eq('run_id', runId).select('id');
  const upd = await a.from('run_starts').update({ started_at: '2000-01-01T00:00:00Z' }).eq('run_id', runId).select('id');
  check('A cannot delete their own run start', (!!del.error || rows(del) === 0) && (await runsToday(a)) === 1);
  check('A cannot change their own run start', (!!upd.error || rows(upd) === 0) && (await runsToday(a)) === 1);
  const backdated = await a.from('run_starts').insert({ run_id: `run_${randomBytes(8).toString('hex')}`, started_at: '2000-01-01T00:00:00Z' });
  check('A cannot log a back-dated run start', !!backdated.error);

  // ---------- constraints ----------
  const badSource = await a.from('workspaces').insert({ name: 'x', company_name: 'x', source: 'other', content: {}, content_hash: 'x', stats: {} });
  check('a workspace with an unknown source is refused', !!badSource.error);

  // ---------- deleting a workspace keeps the run and the badge ----------
  check('A deletes the workspace', rows(await a.from('workspaces').delete().eq('id', ws.id).select('id')) === 1);
  const orphan = await a.from('runs').select('id,workspace_id').eq('id', runId).maybeSingle();
  check('the run stays, without its workspace link', !!orphan.data && (orphan.data as { workspace_id: string | null }).workspace_id === null);

  // ---------- closing the account ----------
  await deleteAccount(a);
  const left = await Promise.all(['runs', 'badges', 'run_starts', 'profiles'].map((t) => a.from(t).select('*').limit(1)));
  check('closing the account removes A\'s rows', left.every((r) => !!r.error || rows(r) === 0));
  const back = await client().auth.signInWithPassword({ email: emailA, password });
  check('the closed account can no longer sign in', !!back.error);
  check('B is untouched', (await getProfile(b, idB)).fullName === 'Smoke B');
  await deleteAccount(b);
}

/** A minimal cookie jar: enough to carry the session cookie between calls. */
class Jar {
  private cookies = new Map<string, string>();
  store(res: Response): void {
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      const at = pair.indexOf('=');
      const name = pair.slice(0, at).trim();
      const value = pair.slice(at + 1).trim();
      if (!value || /max-age=0|expires=thu, 01 jan 1970/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
  }
  header(): string {
    return [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  get size(): number {
    return this.cookies.size;
  }
  /** True when the jar holds the session itself, not just a helper cookie. */
  get hasSession(): boolean {
    return [...this.cookies.keys()].some((name) => /-auth-token(.d+)?$/.test(name));
  }
}

/** A made-up client address per run, so repeated runs do not trip the sign-in throttle. */
const ADDRESS = `10.${randomBytes(1)[0]}.${randomBytes(1)[0]}.${randomBytes(1)[0]}`;

async function httpChecks(base: string): Promise<void> {
  const jar = new Jar();
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const email = `smoke-http-${stamp}@example.test`;
  const password = `smoke-${randomBytes(9).toString('hex')}`;
  const call = async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { 'X-Forwarded-For': ADDRESS, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.size ? { Cookie: jar.header() } : {}), ...headers }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
    jar.store(res);
    const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
    return { status: res.status, json, res };
  };

  const health = await call('GET', '/api/health');
  check('health reports the database', health.status === 200 && health.json?.database === 'ok' && health.json?.signedIn === false, JSON.stringify({ status: health.status, database: health.json?.database, signedIn: health.json?.signedIn }));

  for (const path of ['/api/me', '/api/workspaces', '/api/runs', '/api/badges']) {
    const res = await call('GET', path);
    check(`signed out: GET ${path} answers 401`, res.status === 401 && (res.json?.error as { code?: string } | undefined)?.code === 'SIGNED_OUT');
  }
  const startOut = await call('POST', '/api/run/start', {});
  check('signed out: POST /api/run/start answers 401', startOut.status === 401);
  const agentOut = await call('POST', '/api/agents/recruiter', {});
  check('signed out: POST /api/agents/recruiter answers 401 in the agent envelope', agentOut.status === 401 && Array.isArray(agentOut.json?.ledgerEntries) && agentOut.json?.ticket === '');
  // The one thing a visitor with no account may do: the built-in demo company. A step still needs a ticket of that run.
  const otherWs = await call('POST', '/api/run/start', { workspaceId: '00000000-0000-4000-8000-000000000000', jobId: 'refund-agent' });
  check('signed out: a run on any workspace but the demo answers 401', otherWs.status === 401);
  const demoSetup = await call('POST', '/api/run/start', { workspaceId: 'demo', setup: true });
  check('signed out: the demo company gives no ticket for building a workspace', demoSetup.status === 401);
  const demoStep = await call('POST', '/api/agents/recruiter', { ticket: 'not.a-ticket', runId: 'run_0000000000000000', input: { workspaceId: 'demo', jobText: 'x'.repeat(30) } });
  check('signed out: a step on the demo company without a real ticket is refused', demoStep.status === 401 && (demoStep.json?.error as { code?: string } | undefined)?.code === 'TICKET_INVALID');
  const page = await call('GET', '/dashboard');
  check('signed out: /dashboard redirects to sign in', [302, 303, 307, 308].includes(page.status) && (page.res.headers.get('location') ?? '').includes('/sign-in?next=%2Fdashboard'), `status ${page.status}, location ${page.res.headers.get('location')}`);

  const weak = await call('POST', '/api/auth/sign-up', { name: 'Smoke Http', email, password: 'short' });
  check('sign-up refuses a short password', weak.status === 400);
  const up = await call('POST', '/api/auth/sign-up', { name: 'Smoke Http', email, password });
  check('sign-up succeeds and sets a session cookie', up.status === 200 && up.json?.ok === true && jar.size > 0, JSON.stringify(up.json));
  const setCookie = up.res.headers.getSetCookie().join('\n');
  check('the session cookie is HttpOnly and SameSite=Lax', /httponly/i.test(setCookie) && /samesite=lax/i.test(setCookie));

  const me = await call('GET', '/api/me');
  const profile = me.json?.profile as { fullName?: string } | undefined;
  const usage = me.json?.usage as { runsToday?: number; limit?: number } | undefined;
  check('GET /api/me returns the user, profile and usage', me.status === 200 && (me.json?.user as { email?: string })?.email === email && profile?.fullName === 'Smoke Http' && usage?.runsToday === 0 && typeof usage.limit === 'number', JSON.stringify(me.json));

  const foreign = await call('POST', '/api/workspaces', { file: TINY_WORKSPACE, madeUp: true }, { Origin: 'https://evil.example' });
  check('a write from another site is refused', foreign.status === 403);
  const unconfirmed = await call('POST', '/api/workspaces', { file: TINY_WORKSPACE });
  check('a valid file is refused without the made-up-data confirmation', unconfirmed.status === 400 && /made-up or public data/.test(((unconfirmed.json?.errors as string[]) ?? []).join(' ')));
  const denied = await call('POST', '/api/workspaces', { file: TINY_WORKSPACE, madeUp: false });
  check('and with the confirmation set to false', denied.status === 400);
  const bad = await call('POST', '/api/workspaces', { file: { format: 'something-else' }, madeUp: true });
  check('a file in the wrong format is refused with reasons', bad.status === 400 && Array.isArray(bad.json?.errors) && (bad.json?.errors as string[]).length > 0);
  const secret = await call('POST', '/api/workspaces', { file: { ...TINY_WORKSPACE, about: 'password = hunter2hunter2' }, madeUp: true });
  check('a file containing a secret is refused', secret.status === 400 && /password/.test(((secret.json?.errors as string[]) ?? []).join(' ')));
  const created = await call('POST', '/api/workspaces', { file: TINY_WORKSPACE, madeUp: true });
  const ws = created.json?.workspace as { id?: string; hasRecords?: boolean; stats?: { tools?: number } } | undefined;
  check('POST /api/workspaces stores a valid file', created.status === 201 && !!ws?.id && ws.hasRecords === true && ws.stats?.tools === 1, JSON.stringify(created.json));
  const list = await call('GET', '/api/workspaces');
  check('GET /api/workspaces lists it', list.status === 200 && ((list.json?.workspaces as { id: string }[]) ?? []).some((w) => w.id === ws?.id));
  const detail = await call('GET', `/api/workspaces/${ws?.id}`);
  const d = detail.json?.workspace as { hash?: string; file?: { format?: string } } | undefined;
  check('GET /api/workspaces/<id> returns the file and its hash', detail.status === 200 && d?.file?.format === 'badge-office.workspace/v1' && !!d.hash);
  const renamed = await call('PATCH', `/api/workspaces/${ws?.id}`, { name: 'Renamed' });
  check('PATCH /api/workspaces/<id> renames it', renamed.status === 200 && (renamed.json?.workspace as { name?: string })?.name === 'Renamed');
  check('an unknown workspace answers 404', (await call('GET', '/api/workspaces/00000000-0000-4000-8000-000000000000')).status === 404);

  const unsaved = await call('PUT', '/api/runs/run_0123456789abcdef', { state: runState('run_0123456789abcdef') });
  check('a run that was not started through the server cannot be saved', unsaved.status === 404);
  check('GET /api/runs and /api/badges answer with empty lists', ((await call('GET', '/api/runs')).json?.runs as unknown[])?.length === 0 && ((await call('GET', '/api/badges')).json?.badges as unknown[])?.length === 0);

  // ---------- a run: started by the server, saved by the browser ----------
  const jobText = 'Read each open support ticket and tell the customer what happens next.';
  const noWorkspace = await call('POST', '/api/run/start', { workspaceId: '00000000-0000-4000-8000-000000000000', jobText });
  check('a run cannot start on a workspace that is not yours', noWorkspace.status === 404, `status ${noWorkspace.status}`);
  const started = await call('POST', '/api/run/start', { workspaceId: ws?.id, jobText, appetite: 'balanced' });
  const output = started.json?.output as { runId?: string; tickets?: Record<string, string> } | undefined;
  const runId = output?.runId ?? '';
  check('POST /api/run/start issues tickets for the signed-in user', started.status === 200 && !!runId && !!output?.tickets?.a, JSON.stringify(started.json?.error ?? {}));
  if (runId) {
    const usedNow = ((await call('GET', '/api/me')).json?.usage as { runsToday?: number } | undefined)?.runsToday;
    check('the start counts against the daily allowance', usedNow === 1, `runsToday ${usedNow}`);

    if (/^(mock|recorded)/.test(String(health.json?.model ?? ''))) {
      // Only with the mock model: a real model would spend tokens here.
      const step = await call('POST', '/api/agents/recruiter', { ticket: output?.tickets?.a, runId, input: { workspaceId: ws?.id, jobText, station: 1 } });
      check('an agent step loads the workspace through the session', step.status === 200 && step.json?.ok === true, JSON.stringify(step.json?.error ?? {}));
      const stolen = await call('POST', '/api/agents/recruiter', { ticket: output?.tickets?.a, runId, input: { workspaceId: '00000000-0000-4000-8000-000000000000', jobText, station: 1 } });
      check('a ticket cannot be used on another workspace', stolen.status >= 400, `status ${stolen.status}`);
    }

    const put = await call('PUT', `/api/runs/${runId}`, { state: runState(runId) });
    const putRun = put.json?.run as { id?: string; workspaceId?: string; phase?: string } | undefined;
    check('PUT /api/runs/<id> stores the run and links the workspace it started on', put.status === 200 && putRun?.id === runId && putRun.workspaceId === ws?.id && put.json?.registered === false, JSON.stringify(put.json));
    const tampered = runState(runId);
    tampered.ledger = tampered.ledger.map((e) => ({ ...e, output: { summary: 'Edited afterwards', full: 'Edited afterwards' } }));
    check('a run whose ledger was edited is refused', (await call('PUT', `/api/runs/${runId}`, { state: tampered })).status === 400);
    check('a run sent to the wrong address is refused', (await call('PUT', `/api/runs/${runId}`, { state: runState('run_ffffffffffffffff') })).status === 400);
    const listed = (await call('GET', '/api/runs')).json?.runs as { id: string; state?: unknown }[] | undefined;
    check('GET /api/runs lists it without its contents', !!listed?.some((r) => r.id === runId) && listed.every((r) => r.state === undefined));
    const got = await call('GET', `/api/runs/${runId}`);
    check('GET /api/runs/<id> returns the whole run', got.status === 200 && (got.json?.state as { runId?: string })?.runId === runId);

    // ---------- the run ends with a signed badge: it joins the registry ----------
    const parsedWs = parseWorkspaceFile(TINY_WORKSPACE);
    if (parsedWs.ok) {
      const draft = assembleBadge({ badgeId: 'bdg_smoke_http', version: 1, status: 'issued', agent: { name: 'Smoke Agent', purpose: 'Answer tickets', model: 'mock', promptVersion: 'v1' }, catalog: parsedWs.workspace.catalog, grants: numberGrants([{ op: 'helpdesk.read_ticket', taskIds: ['T1'], lane: 'fast', rationale: 'reads the ticket it answers', constraints: {} }]) });
      const badge = sealBadge({ ...draft, signatures: [makeSignature(draft, 'Smoke Signer', 'Risk owner', new Date().toISOString())] });
      const done = { ...runState(runId), phase: 'done' as const, finishedAt: new Date().toISOString(), badges: [{ badge, notes: [], lanes: [] }] };
      const finished = await call('PUT', `/api/runs/${runId}`, { state: done, catalog: parsedWs.workspace.catalog });
      check('a finished run with a signed badge is stored and its badge registered', finished.status === 200 && finished.json?.registered === true && (finished.json?.run as { badgeStatus?: string })?.badgeStatus === 'issued', JSON.stringify(finished.json));
      const badges = (await call('GET', '/api/badges')).json?.badges as { badgeId: string; signedBy?: string; runId?: string; workspaceId?: string; status: string }[] | undefined;
      const row = badges?.find((b) => b.badgeId === 'bdg_smoke_http');
      check('GET /api/badges lists the badge with its signer and its run', row?.signedBy === 'Smoke Signer' && row.runId === runId && row.workspaceId === ws?.id && row.status === 'issued', JSON.stringify(row ?? {}));
      check('GET /api/runs/<id> returns the company description stored with the run', ((await call('GET', `/api/runs/${runId}`)).json?.catalog as { company?: { name?: string } } | undefined)?.company?.name === 'Smoke Test Co.');

      const forgedBadge = { ...badge, status: 'issued_with_conditions' };
      check('a badge that does not match its own hash is refused', (await call('PUT', '/api/badges/bdg_smoke_http', { badge: forgedBadge })).status === 400);
      const forgedRun = { ...done, badges: [{ badge: forgedBadge, notes: [], lanes: [] }] };
      check('a run carrying such a badge is refused', (await call('PUT', `/api/runs/${runId}`, { state: forgedRun })).status === 400);
      const revoked = sealBadge({ ...badge, status: 'revoked' });
      const revoke = await call('PUT', '/api/badges/bdg_smoke_http', { badge: revoked, addedTools: ['helpdesk.close_ticket'] });
      const revokedRow = revoke.json?.badge as { status?: string; addedTools?: string[]; runId?: string } | undefined;
      check('PUT /api/badges/<id> records a later state and keeps the link to its run', revoke.status === 200 && revokedRow?.status === 'revoked' && revokedRow.addedTools?.[0] === 'helpdesk.close_ticket' && revokedRow.runId === runId, JSON.stringify(revoke.json));
      await call('PUT', `/api/runs/${runId}`, { state: done });
      check('saving the run again does not undo the revocation', ((await call('GET', '/api/badges/bdg_smoke_http')).json?.badge as { status?: string } | undefined)?.status === 'revoked');
      check('DELETE /api/badges/<id> removes it', (await call('DELETE', '/api/badges/bdg_smoke_http')).status === 200 && (await call('GET', '/api/badges/bdg_smoke_http')).status === 404);
    }

    const limit = Number(((await call('GET', '/api/me')).json?.usage as { limit?: number } | undefined)?.limit ?? 0);
    let lastOk = 200;
    for (let i = 1; i < limit && i < 12 && lastOk === 200; i++) lastOk = (await call('POST', '/api/run/start', { workspaceId: ws?.id, jobText })).status;
    const over = await call('POST', '/api/run/start', { workspaceId: ws?.id, jobText });
    check(`after ${limit} runs in a day the next start is refused`, lastOk === 200 && over.status === 429 && (over.json?.error as { code?: string } | undefined)?.code === 'DAILY_LIMIT', `last allowed ${lastOk}, then ${over.status} ${JSON.stringify(over.json?.error ?? {})}`);
    check('DELETE /api/runs/<id> removes it', (await call('DELETE', `/api/runs/${runId}`)).status === 200 && (await call('GET', `/api/runs/${runId}`)).status === 404);
  }

  const patched = await call('PATCH', '/api/me', { jobTitle: 'Risk owner', guideSeen: true });
  const p = patched.json?.profile as { jobTitle?: string; guideSeenAt?: string | null } | undefined;
  check('PATCH /api/me updates the profile', patched.status === 200 && p?.jobTitle === 'Risk owner' && !!p.guideSeenAt);

  const guest = await call('GET', '/sign-in');
  check('signed in: /sign-in redirects to the dashboard', [302, 303, 307, 308].includes(guest.status) && (guest.res.headers.get('location') ?? '').endsWith('/dashboard'), `status ${guest.status}`);

  check('POST /api/auth/sign-out ends the session', (await call('POST', '/api/auth/sign-out')).status === 200 && (await call('GET', '/api/me')).status === 401);
  const wrong = await call('POST', '/api/auth/sign-in', { email, password: `${password}x` });
  check('sign-in refuses a wrong password in plain words', wrong.status === 400 && (wrong.json?.error as { message?: string })?.message === 'That email and password do not match.');
  const inAgain = await call('POST', '/api/auth/sign-in', { email, password });
  check('sign-in works again', inAgain.status === 200 && (await call('GET', '/api/me')).status === 200);

  check('DELETE /api/workspaces/<id> removes it', (await call('DELETE', `/api/workspaces/${ws?.id}`)).status === 200 && (await call('GET', `/api/workspaces/${ws?.id}`)).status === 404);
  check('DELETE /api/me closes the account', (await call('DELETE', '/api/me')).status === 200 && (await call('GET', '/api/me')).status === 401);
  const gone = await call('POST', '/api/auth/sign-in', { email, password });
  check('the closed account can no longer sign in', gone.status === 400);
}

const unescapeHtml = (v: string) => v.replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The hidden fields React puts in a form so it can be posted to its server action without JavaScript. */
function hiddenFields(html: string): [string, string][] {
  const form = /<form[^>]*>([\s\S]*?)<\/form>/.exec(html)?.[1] ?? '';
  return [...form.matchAll(/<input type="hidden" name="([^"]*)"(?: value="([^"]*)")?\/>/g)].map((m): [string, string] => [unescapeHtml(m[1]), unescapeHtml(m[2] ?? '')]);
}

/**
 * The pages' own forms (posted as a browser without JavaScript would) and the
 * password-reset email, read from the local mail catcher.
 */
async function formAndEmailChecks(base: string, mail: string): Promise<void> {
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const email = `smoke-form-${stamp}@example.test`;
  const password = `smoke-${randomBytes(9).toString('hex')}`;
  const newPassword = `smoke-${randomBytes(9).toString('hex')}`;
  const jar = new Jar();
  const send = async (method: string, path: string, init: { json?: unknown; form?: FormData } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      redirect: 'manual',
      headers: { 'X-Forwarded-For': ADDRESS, Origin: base, ...(init.json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.size ? { Cookie: jar.header() } : {}) },
      ...(init.json !== undefined ? { body: JSON.stringify(init.json) } : init.form ? { body: init.form } : {}),
    });
    jar.store(res);
    return res;
  };
  const postForm = async (path: string, fields: Record<string, string>) => {
    const page = await (await send('GET', path)).text();
    const form = new FormData();
    for (const [k, v] of hiddenFields(page)) form.append(k, v);
    // set, not append: a field given here replaces the page's own hidden field of the same name.
    for (const [k, v] of Object.entries(fields)) form.set(k, v);
    return send('POST', path, { form });
  };

  const page = await send('GET', '/sign-up');
  const html = await page.text();
  check('the sign-up page renders a form that works without JavaScript', page.status === 200 && hiddenFields(html).some(([k]) => k.startsWith('$ACTION')) && /name="email"/.test(html) && /autoComplete="new-password"/i.test(html));

  const up = await postForm('/sign-up', { name: 'Smoke Form', email, password });
  check('posting the sign-up form signs in and redirects to the dashboard', up.status === 303 && (up.headers.get('location') ?? '').endsWith('/dashboard') && jar.size > 0, `status ${up.status}, location ${up.headers.get('location')}`);
  const dash = await send('GET', '/dashboard');
  const dashHtml = await dash.text();
  check('a server-rendered page sees the signed-in user', dash.status === 200 && dashHtml.includes(email) && dashHtml.includes('Smoke Form'), `status ${dash.status}`);

  const out = await postForm('/dashboard', {});
  check('the sign-out form action ends the session', out.status === 303 && (await send('GET', '/api/me')).status === 401, `status ${out.status}`);

  const wrong = await postForm('/sign-in', { email, password: `${password}x` });
  const wrongHtml = await wrong.text();
  check('the sign-in form shows a plain message for a wrong password', wrong.status === 200 && wrongHtml.includes('That email and password do not match.') && wrongHtml.includes(email) && !wrongHtml.includes(password), `status ${wrong.status}`);
  const open = await postForm('/sign-in?next=%2Fworkspaces', { email, password, next: '//evil.example/x' });
  check('the sign-in form refuses a redirect to another site', open.status === 303 && (open.headers.get('location') ?? '').endsWith('/dashboard'), `status ${open.status}, location ${open.headers.get('location')}`);
  await send('POST', '/api/auth/sign-out');

  // ---------- password reset through the emailed link ----------
  const asked = await send('POST', '/api/auth/forgot-password', { json: { email } });
  const unknown = await send('POST', '/api/auth/forgot-password', { json: { email: `nobody-${stamp}@example.test` } });
  check('asking for a reset answers the same for a known and an unknown address', asked.status === 200 && unknown.status === 200, `statuses ${asked.status}, ${unknown.status}`);

  let link = '';
  for (let i = 0; i < 20 && !link; i++) {
    const found = (await (await fetch(`${mail}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json().catch(() => null)) as { messages?: { ID: string; Subject: string }[] } | null;
    const message = found?.messages?.find((m) => /reset/i.test(m.Subject));
    if (message) {
      const body = (await (await fetch(`${mail}/api/v1/message/${message.ID}`)).json()) as { HTML?: string };
      link = unescapeHtml(/href="([^"]*\/auth\/confirm\?[^"]*)"/.exec(body.HTML ?? '')?.[1] ?? '');
    } else await new Promise((r) => setTimeout(r, 500));
  }
  check("the reset email arrives and links to this app's /auth/confirm", /token_hash=/.test(link) && /type=recovery/.test(link), link ? 'unexpected link' : 'no email found');
  if (link) {
    const target = new URL(link);
    const path = `${target.pathname}${target.search}`;
    const confirmed = await send('GET', path);
    check('opening the link signs in and redirects to the new-password page', [302, 303, 307].includes(confirmed.status) && (confirmed.headers.get('location') ?? '').endsWith('/reset-password') && jar.size > 0, `status ${confirmed.status}, location ${confirmed.headers.get('location')}`);
    const resetPage = await send('GET', '/reset-password');
    check('the new-password page names the account', resetPage.status === 200 && (await resetPage.text()).includes(email), `status ${resetPage.status}`);
    const changed = await send('POST', '/api/auth/reset-password', { json: { password: newPassword } });
    check('a new password is accepted', changed.status === 200, `status ${changed.status}`);
    await send('POST', '/api/auth/sign-out');
    const again = new Jar();
    const reuse = await fetch(`${base}${path}`, { redirect: 'manual', headers: { 'X-Forwarded-For': ADDRESS } });
    again.store(reuse);
    check('the link works only once', (reuse.headers.get('location') ?? '').includes('/forgot-password?notice=link') && again.size === 0, `location ${reuse.headers.get('location')}`);
    check('the old password no longer signs in', (await send('POST', '/api/auth/sign-in', { json: { email, password } })).status === 400);
    check('the new password signs in', (await send('POST', '/api/auth/sign-in', { json: { email, password: newPassword } })).status === 200);
  }
  const noSession = await fetch(`${base}/reset-password`, { redirect: 'manual' });
  check('the new-password page without a reset session sends the visitor to ask for a link', (noSession.headers.get('location') ?? '').includes('/forgot-password'), `status ${noSession.status}`);
  if ((await send('GET', '/api/me')).status === 200) await send('DELETE', '/api/me');
}

/**
 * Sign-up when the sign-in service asks new accounts to confirm their email
 * first (the default on a cloud project). Run with --confirmations after
 * setting enable_confirmations = true in supabase/config.toml and restarting.
 */
async function confirmationChecks(base: string, mail: string): Promise<void> {
  const stamp = `${Date.now()}-${randomBytes(3).toString('hex')}`;
  const email = `smoke-confirm-${stamp}@example.test`;
  const password = `smoke-${randomBytes(9).toString('hex')}`;
  const jar = new Jar();
  const send = async (method: string, path: string, json?: unknown) => {
    const res = await fetch(`${base}${path}`, { method, redirect: 'manual', headers: { 'X-Forwarded-For': ADDRESS, Origin: base, ...(json !== undefined ? { 'Content-Type': 'application/json' } : {}), ...(jar.size ? { Cookie: jar.header() } : {}) }, ...(json !== undefined ? { body: JSON.stringify(json) } : {}) });
    jar.store(res);
    return res;
  };
  const up = await send('POST', '/api/auth/sign-up', { name: 'Smoke Confirm', email, password });
  const upJson = (await up.json().catch(() => null)) as { ok?: boolean; confirm?: boolean } | null;
  check('sign-up asks for confirmation and gives no session yet', up.status === 200 && upJson?.confirm === true && !jar.hasSession, JSON.stringify(upJson));
  if (upJson?.confirm !== true) return;
  // The sign-in service sends at most one email per address per second.
  await new Promise((r) => setTimeout(r, 1500));
  const twice = await send('POST', '/api/auth/sign-up', { name: 'Someone Else', email, password: `${password}-other` });
  const twiceJson = (await twice.json().catch(() => null)) as { confirm?: boolean } | null;
  check('signing up again with the same address answers the same way', twice.status === 200 && twiceJson?.confirm === true && !jar.hasSession, `status ${twice.status} ${JSON.stringify(twiceJson)}`);
  const early = await send('POST', '/api/auth/sign-in', { email, password });
  const earlyJson = (await early.json().catch(() => null)) as { error?: { message?: string } } | null;
  check('signing in before confirming explains what to do', early.status === 400 && /confirm your email/i.test(earlyJson?.error?.message ?? ''), earlyJson?.error?.message);

  let link = '';
  for (let i = 0; i < 20 && !link; i++) {
    const found = (await (await fetch(`${mail}/api/v1/search?query=${encodeURIComponent(`to:${email}`)}`)).json().catch(() => null)) as { messages?: { ID: string; Subject: string }[] } | null;
    const message = found?.messages?.find((m) => /confirm/i.test(m.Subject));
    if (message) {
      const body = (await (await fetch(`${mail}/api/v1/message/${message.ID}`)).json()) as { HTML?: string };
      link = unescapeHtml(/href="([^"]*\/auth\/confirm\?[^"]*)"/.exec(body.HTML ?? '')?.[1] ?? '');
    } else await new Promise((r) => setTimeout(r, 500));
  }
  check("the confirmation email arrives and links to this app's /auth/confirm", /token_hash=/.test(link) && /type=email/.test(link), link ? 'unexpected link' : 'no email found');
  if (!link) return;
  const target = new URL(link);
  const confirmed = await send('GET', `${target.pathname}${target.search}`);
  check('opening the link confirms the account, signs in and goes to the dashboard', [302, 303, 307].includes(confirmed.status) && (confirmed.headers.get('location') ?? '').endsWith('/dashboard') && jar.size > 0, `status ${confirmed.status}, location ${confirmed.headers.get('location')}`);
  const me = await send('GET', '/api/me');
  const meJson = (await me.json().catch(() => null)) as { user?: { email?: string }; profile?: { fullName?: string } } | null;
  check('the confirmed account is signed in with its profile', me.status === 200 && meJson?.user?.email === email && meJson.profile?.fullName === 'Smoke Confirm', JSON.stringify(meJson));
  await send('DELETE', '/api/me');
}

async function main(): Promise<void> {
  loadEnv();
  const config = getConfig();
  if (!hasDatabase(config)) {
    console.error('SUPABASE_URL and SUPABASE_PUBLISHABLE_KEY are not set. Run "npm run db:start" and copy the values from "npm run db:status" into .env.local.');
    process.exitCode = 1;
    return;
  }
  const url = config.supabase.url!;
  const host = new URL(url).hostname;
  if (host !== '127.0.0.1' && host !== 'localhost') {
    console.error(`This test creates and deletes accounts, so it only runs against a local database. SUPABASE_URL points at ${host}.`);
    process.exitCode = 1;
    return;
  }
  const http = arg('http');
  if (flag('confirmations')) {
    if (!http || http === 'true') {
      console.error('--confirmations needs --http <address of the running app>.');
      process.exitCode = 1;
      return;
    }
    const mail = (arg('mail') ?? 'http://127.0.0.1:54324').replace(/\/+$/, '');
    console.log(`Sign-up with email confirmation on ${http}`);
    await confirmationChecks(http.replace(/\/+$/, ''), mail);
    console.log(failed ? `\n${failed} check${failed === 1 ? '' : 's'} FAILED` : '\nAll checks passed');
    process.exitCode = failed ? 1 : 0;
    return;
  }
  console.log(`Database rules on ${url}`);
  await databaseChecks(url, config.supabase.publishableKey!);
  if (http && http !== 'true') {
    console.log(`\nApp routes on ${http}`);
    await httpChecks(http.replace(/\/+$/, ''));
    const mail = (arg('mail') ?? 'http://127.0.0.1:54324').replace(/\/+$/, '');
    console.log(`\nForms and the password-reset email (mail catcher at ${mail})`);
    await formAndEmailChecks(http.replace(/\/+$/, ''), mail);
  }
  console.log(failed ? `\n${failed} check${failed === 1 ? '' : 's'} FAILED` : '\nAll checks passed');
  process.exitCode = failed ? 1 : 0;
}

main().catch((err) => {
  console.error('The smoke test stopped on an error:', (err as Error)?.message);
  process.exitCode = 1;
});
