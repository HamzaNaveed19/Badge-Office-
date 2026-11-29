import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DEMO_WORKSPACE_ID, GUEST_USER_ID, OWN_WORKSPACE_ID, asksForDemo, demoWorkspace, guestSession } from '@/lib/agents/demo';
import { GUEST_DAY_FULL, guestStart, guestStep } from '@/lib/agents/guest-route';
import { MADE_UP_MISSING, checkWorkspaceFile } from '@/lib/workspace/check';
import type { ErrorCode } from '@/lib/agents/protocol';
import { getConfig, misconfigured } from '@/lib/config';
import { GUEST_PASS_COOKIE, dayOf, guestPassCookie, memoryGuestMeter, readGuestPass } from '@/lib/guard/guest-pass';
import { MockProvider } from '@/lib/llm/mock';
import { verifyBadgeHash } from '@/lib/badge/schema';
import { verifyChain } from '@/lib/ledger/ledger';
import { workspaceHash } from '@/lib/workspace/schema';
import { DEMO, DEMO_ID, DEMO_PATH, DEMO_START, agentCall, decodeTicket, demoJob, drive, makeServer, openRun, testConfig, testSession } from '../helpers';

const SECRET = 'test-ticket-secret';
const NOON = Date.UTC(2026, 10, 29, 12, 0, 0);
const DAY = 86_400_000;
const GUEST_START = { workspaceId: DEMO_WORKSPACE_ID, jobId: 'refund-agent' };
const recruiterInput = (workspaceId: string) => ({ workspaceId, jobId: 'refund-agent', jobText: demoJob().jobText, station: 1 as const });

/** The name=value part of a Set-Cookie value, as a browser would send it back. */
const sentBack = (setCookie: string) => setCookie.split(';')[0];

type Refused = { status: number; body: { ok: boolean; error?: { code: ErrorCode; message: string; retryable: boolean } } };
const refusal = (res: Refused) => {
  expect(res.body.ok).toBe(false);
  return { status: res.status, ...res.body.error! };
};

describe('the built-in demo company', () => {
  it('is the same content as the public demo file, so a run tied to it is tied to that file', () => {
    const demo = demoWorkspace();
    expect(demo.id).toBe(DEMO_WORKSPACE_ID);
    expect(demo.confirmed).toBe(true);
    expect(demo.hash).toBe(workspaceHash(DEMO));
    expect(demo.workspace.jobs.map((j) => j.id)).toEqual(['refund-agent', 'invoice-agent', 'release-agent', 'migration-agent']);
    // Parsed once and reused.
    expect(demoWorkspace()).toBe(demo);
  });

  it('recognises a start request and an agent step that ask for it, and nothing else', () => {
    expect(asksForDemo({ workspaceId: 'demo', jobId: 'refund-agent' })).toBe(true);
    expect(asksForDemo({ ticket: 't', runId: 'r', input: { workspaceId: 'demo' } })).toBe(true);
    for (const other of [null, undefined, 'demo', 7, [], {}, { workspaceId: 'ws-1' }, { input: null }, { input: { workspaceId: 'ws-1' } }, { setup: true }, { input: { tools: [] } }]) {
      expect(asksForDemo(other), JSON.stringify(other)).toBe(false);
    }
  });
});

describe('the guest session: a web visitor', () => {
  it('holds the demo company and no other workspace', async () => {
    const guest = guestSession();
    expect(guest.userId).toBe(GUEST_USER_ID);
    expect(guest.guest).toBe(true);
    expect((await guest.workspace(DEMO_WORKSPACE_ID))?.hash).toBe(workspaceHash(DEMO));
    expect(await guest.workspace(DEMO_ID)).toBeUndefined();
    expect(await guest.workspace('00000000-0000-4000-8000-000000000000')).toBeUndefined();
  });

  it('starts a run on the demo company, with tickets tied to the guest and to that company', async () => {
    const run = await openRun(makeServer(), GUEST_START, guestSession());
    for (const lane of ['a', 'b', 'c'] as const) {
      expect(decodeTicket(run.tickets[lane])).toMatchObject({ runId: run.runId, kind: 'job', uid: GUEST_USER_ID, ws: DEMO_WORKSPACE_ID, wsh: workspaceHash(DEMO) });
    }
  });

  it('may describe a job in its own words on the demo company; the text is screened as for anyone', async () => {
    const server = makeServer();
    const run = await openRun(server, { workspaceId: DEMO_WORKSPACE_ID, jobText: 'Refund customers for damaged or missing orders, up to 200 dollars without asking.' }, guestSession());
    expect(decodeTicket(run.tickets.a).kind).toBe('custom');
    expect(refusal(await server.start({ workspaceId: DEMO_WORKSPACE_ID, jobText: `Use the key sk-${'a'.repeat(40)} to refund every order in the queue.` }, { session: guestSession() }))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
  });

  it('cannot start a run on any other workspace, nor get a ticket for the Catalog Builder', async () => {
    const server = makeServer();
    expect(refusal(await server.start(DEMO_START, { session: guestSession() }))).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });
    const setup = refusal(await server.start({ setup: true }, { session: guestSession() }));
    expect(setup).toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(setup.message).toMatch(/workspace file/);
    expect(refusal(await server.start({ setup: true, workspaceId: DEMO_WORKSPACE_ID }, { session: guestSession() }))).toMatchObject({ status: 400, code: 'BAD_REQUEST' });
  });

  it("a guest's ticket does not work for another session, and another session's ticket does not work for a guest", async () => {
    const server = makeServer();
    const guestRun = await openRun(server, GUEST_START, guestSession());
    const asUser = await server.agent('recruiter', { ticket: guestRun.tickets.a, runId: guestRun.runId, input: recruiterInput(DEMO_WORKSPACE_ID) }, { session: testSession() });
    expect(refusal(asUser)).toMatchObject({ status: 401, code: 'TICKET_INVALID' });

    const userRun = await openRun(server, DEMO_START, testSession());
    const asGuest = await server.agent('recruiter', { ticket: userRun.tickets.a, runId: userRun.runId, input: recruiterInput(DEMO_ID) }, { session: guestSession() });
    expect(refusal(asGuest)).toMatchObject({ status: 401, code: 'TICKET_INVALID' });
    // Nor can a guest's ticket be pointed at another workspace.
    const elsewhere = await server.agent('recruiter', { ticket: guestRun.tickets.a, runId: guestRun.runId, input: recruiterInput(DEMO_ID) }, { session: guestSession() });
    expect(refusal(elsewhere)).toMatchObject({ status: 401, code: 'TICKET_INVALID' });
  });

  it('runs a whole job to a signed badge with no sign-in and no model', async () => {
    const { state } = await drive({ session: guestSession(), workspaceId: DEMO_WORKSPACE_ID });
    expect(state.phase).toBe('done');
    expect(state.workspaceId).toBe(DEMO_WORKSPACE_ID);
    const badge = state.badges.at(-1)!.badge;
    expect(['issued', 'issued_with_conditions', 'not_certified']).toContain(badge.status);
    expect(badge.signatures[0]?.name).toBe('Sam Signer');
    expect(verifyBadgeHash(badge)).toBe(true);
    expect(verifyChain(state.ledger).ok).toBe(true);
    expect(state.baseline).toBeDefined();
  });

  it('uses its own daily limit, and the refusal says where to go next', async () => {
    const server = makeServer(MockProvider.silent(), { runsPerUserPerDay: 99 });
    const full = refusal(await server.start(GUEST_START, { session: guestSession({ used: 3, limit: 3 }) }));
    expect(full).toMatchObject({ status: 429, code: 'DAILY_LIMIT', retryable: true });
    expect(full.message).toMatch(/This browser has used its 3 live runs/);
    expect(full.message).toMatch(/recorded run/);
    await openRun(server, GUEST_START, guestSession({ used: 2, limit: 3 }));
  });
});

describe('the guest pass: live runs counted per browser in a signed cookie', () => {
  it('reads back what it wrote on the same day', () => {
    const cookie = sentBack(guestPassCookie({ day: dayOf(NOON), runs: 2 }, SECRET, false));
    expect(cookie.startsWith(`${GUEST_PASS_COOKIE}=`)).toBe(true);
    expect(readGuestPass(cookie, SECRET, NOON)).toEqual({ day: '2026-11-29', runs: 2 });
    expect(readGuestPass(`theme=dark; ${cookie}; other=1`, SECRET, NOON + 3_600_000)).toEqual({ day: '2026-11-29', runs: 2 });
  });

  it('starts again at zero on a new day, with no cookie, or with a cookie that is not ours', () => {
    const cookie = sentBack(guestPassCookie({ day: dayOf(NOON), runs: 3 }, SECRET, false));
    expect(readGuestPass(cookie, SECRET, NOON + DAY)).toEqual({ day: '2026-11-30', runs: 0 });
    expect(readGuestPass(null, SECRET, NOON).runs).toBe(0);
    expect(readGuestPass('', SECRET, NOON).runs).toBe(0);
    expect(readGuestPass(cookie, 'another-secret', NOON).runs).toBe(0);
    expect(readGuestPass(`${GUEST_PASS_COOKIE}=garbage`, SECRET, NOON).runs).toBe(0);
  });

  it('cannot be lowered by editing the count: a changed cookie counts as none, so only clearing it resets the count', () => {
    const cookie = sentBack(guestPassCookie({ day: dayOf(NOON), runs: 3 }, SECRET, false));
    const edited = cookie.replace('.3.', '.0.');
    expect(edited).not.toBe(cookie);
    expect(readGuestPass(edited, SECRET, NOON).runs).toBe(0);
    // The honest cookie is still read as 3.
    expect(readGuestPass(cookie, SECRET, NOON).runs).toBe(3);
  });

  it('is HttpOnly, Lax, and Secure only when the app is served over https', () => {
    const plain = guestPassCookie({ day: dayOf(NOON), runs: 1 }, SECRET, false);
    expect(plain).toMatch(/; Path=\/; Max-Age=172800; HttpOnly; SameSite=Lax$/);
    expect(guestPassCookie({ day: dayOf(NOON), runs: 1 }, SECRET, true)).toMatch(/; Secure$/);
  });
});

describe('the guest meter: live runs by all guests in a day', () => {
  it('counts up and starts again at zero the next day', async () => {
    const meter = memoryGuestMeter();
    expect(await meter.count(NOON)).toBe(0);
    await meter.add(NOON);
    await meter.add(NOON + 60_000);
    expect(await meter.count(NOON + 120_000)).toBe(2);
    expect(await meter.count(NOON + DAY)).toBe(0);
  });
});

describe('starting a run (POST /api/run/start for the demo company)', () => {
  const config = (patch: Partial<ReturnType<typeof getConfig>['guest']> = {}) => testConfig({ guest: { runsPerBrowserPerDay: 2, runsPerDay: 3, ...patch } });
  const request = (cookie: string | null = null, now = NOON) => ({ cookie, address: 'office', secure: false, now });

  it('starts the run, counts it for this browser and for the day, and hands back the cookie', async () => {
    const cfg = config();
    const server = makeServer();
    const meter = memoryGuestMeter();
    const first = await guestStart(server, cfg, meter, GUEST_START, request());
    expect(first.status).toBe(200);
    expect(first.body.ok).toBe(true);
    expect(readGuestPass(sentBack(first.setCookie!), cfg.ticketSecret, NOON).runs).toBe(1);
    expect(await meter.count(NOON)).toBe(1);

    const second = await guestStart(server, cfg, meter, GUEST_START, request(sentBack(first.setCookie!)));
    expect(second.status).toBe(200);
    expect(readGuestPass(sentBack(second.setCookie!), cfg.ticketSecret, NOON).runs).toBe(2);

    // The third from the same browser is refused, counts nothing and sets no cookie.
    const third = await guestStart(server, cfg, meter, GUEST_START, request(sentBack(second.setCookie!)));
    expect(refusal(third)).toMatchObject({ status: 429, code: 'DAILY_LIMIT' });
    expect(third.setCookie).toBeUndefined();
    expect(await meter.count(NOON)).toBe(2);

    // The next day the same browser may run again.
    const tomorrow = await guestStart(server, cfg, meter, GUEST_START, request(sentBack(second.setCookie!), NOON + DAY));
    expect(tomorrow.status).toBe(200);
    expect(readGuestPass(sentBack(tomorrow.setCookie!), cfg.ticketSecret, NOON + DAY).runs).toBe(1);
  });

  it('stops every guest once the day is full, whichever browser asks, and says so', async () => {
    const cfg = config({ runsPerBrowserPerDay: 99, runsPerDay: 2 });
    const server = makeServer();
    const meter = memoryGuestMeter();
    expect((await guestStart(server, cfg, meter, GUEST_START, request())).status).toBe(200);
    expect((await guestStart(server, cfg, meter, GUEST_START, request())).status).toBe(200);
    const full = await guestStart(server, cfg, meter, GUEST_START, request());
    expect(refusal(full)).toEqual({ status: 429, code: 'DAILY_LIMIT', message: GUEST_DAY_FULL, retryable: true });
    expect(full.setCookie).toBeUndefined();
    expect(await meter.count(NOON)).toBe(2);
  });

  it('counts nothing for a start the server refuses', async () => {
    const cfg = config();
    const meter = memoryGuestMeter();
    const off = await guestStart(makeServer(MockProvider.silent(), { liveMode: false }), cfg, meter, GUEST_START, request());
    expect(refusal(off)).toMatchObject({ status: 503, code: 'LIVE_DISABLED' });
    const badJob = await guestStart(makeServer(), cfg, meter, { workspaceId: DEMO_WORKSPACE_ID, jobId: 'payroll-agent' }, request());
    expect(refusal(badJob)).toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(off.setCookie ?? badJob.setCookie).toBeUndefined();
    expect(await meter.count(NOON)).toBe(0);
  });

  it('has small limits by default that the environment can change', () => {
    expect(getConfig({}).guest).toEqual({ runsPerBrowserPerDay: 5, runsPerDay: 25 });
    expect(getConfig({ GUEST_RUNS_PER_BROWSER_PER_DAY: '9', GUEST_RUNS_PER_DAY: '400' }).guest).toEqual({ runsPerBrowserPerDay: 9, runsPerDay: 400 });
  });
});

describe("a visitor's own company file, carried with every request and stored nowhere", () => {
  const cfg = testConfig({ guest: { runsPerBrowserPerDay: 5, runsPerDay: 5 } });
  const request = { cookie: null, address: 'office', secure: false, now: NOON };
  /** The demo file as a visitor would load it, renamed so it is a different company. */
  const ownFile = () => {
    const file = JSON.parse(readFileSync(DEMO_PATH, 'utf8')) as { company: { name: string } };
    file.company.name = 'Northwind Test Co';
    return file;
  };
  const OWN_START = { workspaceId: OWN_WORKSPACE_ID, jobId: 'refund-agent' };
  const step = (ticket: string, runId: string, workspace?: unknown, workspaceId = OWN_WORKSPACE_ID) =>
    ({ ticket, runId, input: recruiterInput(workspaceId), ...(workspace === undefined ? {} : { workspace }) });

  async function startOwn(server = makeServer(), file: unknown = ownFile()) {
    const res = await guestStart(server, cfg, memoryGuestMeter(), { ...OWN_START, workspace: file, madeUp: true }, request);
    if (!res.body.ok) throw new Error(`start refused: ${res.body.error.message}`);
    return { server, file, output: res.body.output, res };
  }

  it('is checked the same way in the browser and on the server', () => {
    const ok = checkWorkspaceFile(ownFile());
    expect(ok.ok).toBe(true);
    const bad = checkWorkspaceFile({ format: 'nope' });
    expect(bad.ok).toBe(false);
    const big = checkWorkspaceFile({ ...ownFile(), padding: 'x'.repeat(2_000_000) });
    expect(big.ok).toBe(false);
  });

  it('starts a run with no sign-in, with tickets tied to that file and counted like any guest run', async () => {
    const { file, output, res } = await startOwn();
    expect(res.setCookie).toBeDefined();
    const checked = checkWorkspaceFile(file);
    if (!checked.ok) throw new Error(checked.errors.join(' '));
    const hash = workspaceHash(checked.workspace);
    expect(hash).not.toBe(workspaceHash(DEMO));
    for (const lane of ['a', 'b', 'c'] as const) {
      expect(decodeTicket(output.tickets[lane])).toMatchObject({ uid: GUEST_USER_ID, ws: OWN_WORKSPACE_ID, wsh: hash });
    }
  });

  it('is refused without the made-up data confirmation, or when it holds a secret or is not a workspace file', async () => {
    const server = makeServer();
    const unconfirmed = await guestStart(server, cfg, memoryGuestMeter(), { ...OWN_START, workspace: ownFile() }, request);
    expect(refusal(unconfirmed)).toEqual({ status: 400, code: 'INPUT_REJECTED', message: MADE_UP_MISSING, retryable: false });
    expect(unconfirmed.setCookie).toBeUndefined();

    const leaky = ownFile();
    leaky.company.name = `Leaky sk-${'a'.repeat(40)}`;
    expect(refusal(await guestStart(server, cfg, memoryGuestMeter(), { ...OWN_START, workspace: leaky, madeUp: true }, request))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
    expect(refusal(await guestStart(server, cfg, memoryGuestMeter(), { ...OWN_START, workspace: { hello: 'world' }, madeUp: true }, request))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
    // The confirmation alone is not a company.
    expect(refusal(await guestStart(server, cfg, memoryGuestMeter(), { ...OWN_START, madeUp: true }, request))).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });
  });

  it('takes steps only while the same file comes along', async () => {
    const { server, file, output } = await startOwn();
    const ok = await guestStep(server, 'recruiter', step(output.tickets.a, output.runId, file));
    expect(ok.status).toBe(200);
    const ticket = ok.body.ticket;

    // Without the file the workspace is not there.
    expect(refusal(await guestStep(server, 'recruiter', step(ticket, output.runId)))).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });

    // A changed file has a different fingerprint than the one the ticket holds.
    const changed = ownFile();
    changed.company.name = 'Someone Else Ltd';
    const swapped = refusal(await guestStep(server, 'recruiter', step(output.tickets.b, output.runId, changed)));
    expect(swapped).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });
    expect(swapped.message).toMatch(/changed/);
  });

  it('keeps demo tickets and own-company tickets apart', async () => {
    const server = makeServer();
    const demoRun = await openRun(server, GUEST_START, guestSession());
    const asOwn = await guestStep(server, 'recruiter', step(demoRun.tickets.a, demoRun.runId, ownFile()));
    expect(refusal(asOwn)).toMatchObject({ status: 401, code: 'TICKET_INVALID' });

    const { output } = await startOwn(server);
    const asDemo = await guestStep(server, 'recruiter', step(output.tickets.a, output.runId, undefined, DEMO_WORKSPACE_ID));
    expect(refusal(asDemo)).toMatchObject({ status: 401, code: 'TICKET_INVALID' });
  });
});

describe('a deployment that cannot be trusted to finish a run says so before a run starts', () => {
  it('several instances and no ticket secret: live runs are refused, with the reason and the fix', async () => {
    const server = makeServer(MockProvider.silent(), { serverless: true, ticketSecretSet: false });
    const start = refusal(await server.start(GUEST_START, { session: guestSession() }));
    expect(start).toMatchObject({ status: 503, code: 'LIVE_DISABLED' });
    expect(start.message).toMatch(/RUN_TICKET_SECRET/);
    const health = await server.health();
    expect(health).toMatchObject({ ok: false, status: 'live_unavailable', modelReachable: false });
    expect(health.detail).toMatch(/RUN_TICKET_SECRET/);
  });

  it('one server, or a secret that is set, is fine', async () => {
    for (const patch of [{ serverless: false, ticketSecretSet: false }, { serverless: true, ticketSecretSet: true }]) {
      const server = makeServer(MockProvider.silent(), patch);
      expect((await server.start(GUEST_START, { session: guestSession() })).status).toBe(200);
      expect((await server.health()).status).toBe('live');
    }
  });

  it('reads both facts from the environment', () => {
    expect(getConfig({})).toMatchObject({ ticketSecretSet: false, serverless: false });
    expect(getConfig({ RUN_TICKET_SECRET: 'x'.repeat(40) })).toMatchObject({ ticketSecretSet: true, serverless: false });
    expect(getConfig({ VERCEL: '1' })).toMatchObject({ ticketSecretSet: false, serverless: true });
    expect(misconfigured(getConfig({ VERCEL: '1' }))).toMatch(/RUN_TICKET_SECRET/);
    expect(misconfigured(getConfig({ VERCEL: '1', RUN_TICKET_SECRET: 'x'.repeat(40) }))).toBeUndefined();
    expect(misconfigured(getConfig({}))).toBeUndefined();
  });
});

describe('a run ticket cannot be used again to get calls beyond the cap', () => {
  it('refuses a ticket that is well behind the newest one this server has seen, and still accepts one a step behind', async () => {
    const server = makeServer();
    const run = await openRun(server, GUEST_START, guestSession());
    const first = run.tickets.a;
    let previous = first;
    // Spend model calls on lane a until the first ticket is clearly out of date.
    for (let i = 0; i < 6 && decodeTicket(run.tickets.a).calls < 6; i++) {
      previous = run.tickets.a;
      const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput(DEMO_WORKSPACE_ID));
      expect(res.status).toBe(200);
    }
    const spent = decodeTicket(run.tickets.a).calls;
    expect(spent).toBeGreaterThanOrEqual(6);
    // One step never spends more than four calls, which is the allowance for a lost response.
    expect(spent - decodeTicket(previous).calls).toBeLessThanOrEqual(4);

    const replayed = await server.agent('recruiter', { ticket: first, runId: run.runId, input: recruiterInput(DEMO_WORKSPACE_ID) }, { session: run.session });
    const refused = refusal(replayed);
    expect(refused).toMatchObject({ status: 401, code: 'TICKET_INVALID' });
    expect(refused.message).toMatch(/used already/);

    // A response can be lost on the way: the ticket from one step earlier still works.
    const retried = await server.agent('recruiter', { ticket: previous, runId: run.runId, input: recruiterInput(DEMO_WORKSPACE_ID) }, { session: run.session });
    expect(retried.status).toBe(200);
  });

  it('keeps each lane and each run apart', async () => {
    const server = makeServer();
    const run = await openRun(server, GUEST_START, guestSession());
    for (let i = 0; i < 6 && decodeTicket(run.tickets.a).calls < 6; i++) await agentCall(server, 'recruiter', run, 'a', recruiterInput(DEMO_WORKSPACE_ID));
    // Lane b of the same run and lane a of another run are untouched.
    const other = await openRun(server, GUEST_START, guestSession());
    expect((await agentCall(server, 'recruiter', other, 'a', recruiterInput(DEMO_WORKSPACE_ID))).status).toBe(200);
    expect((await server.agent('recruiter', { ticket: run.tickets.b, runId: run.runId, input: recruiterInput(DEMO_WORKSPACE_ID) }, { session: run.session })).status).toBe(200);
  });
});
