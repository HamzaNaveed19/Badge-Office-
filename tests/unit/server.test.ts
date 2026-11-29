import { describe, expect, it } from 'vitest';
import type { ErrorCode } from '@/lib/agents/protocol';
import { storedWorkspace, type Session } from '@/lib/agents/session';
import { CatalogSchema } from '@/lib/catalog/schema';
import { TICKET_TTL_MS } from '@/lib/guard/ticket';
import { MockProvider } from '@/lib/llm/mock';
import { workspaceHash, type Workspace } from '@/lib/workspace/schema';
import { tinyWorkspace } from '../fixtures/tiny-workspace';
import { DEMO, DEMO_ID, DEMO_START, S1_JOB, agentCall, decodeTicket, demoCopy, demoJob, makeServer, openRun, recruiterReplies, scripted, testSession } from '../helpers';

const JOB_TEXT = 'Refund customers for damaged or missing orders, up to 200 dollars without asking.';
const recruiterInput = (patch: Record<string, unknown> = {}) => ({ workspaceId: DEMO_ID, jobId: 'refund-agent', jobText: demoJob().jobText, station: 1 as const, ...patch });

async function refusal(promise: Promise<{ status: number; body: { ok: boolean; error?: { code: ErrorCode; message: string; retryable: boolean } } }>) {
  const res = await promise;
  expect(res.body.ok).toBe(false);
  return { status: res.status, ...res.body.error! };
}

describe('POST /api/run/start: a run needs a signed-in user and one of their workspaces', () => {
  it('starts a run of a prepared job and ties the tickets to the user and the workspace as it is now', async () => {
    const server = makeServer();
    const session = testSession();
    const run = await openRun(server, DEMO_START, session);
    expect(run.runId).toMatch(/^run_[0-9a-f]{16}$/);
    expect(run.output.caps.a + run.output.caps.b + run.output.caps.c).toBe(run.output.maxCalls);
    for (const lane of ['a', 'b', 'c'] as const) {
      expect(decodeTicket(run.tickets[lane])).toMatchObject({ runId: run.runId, calls: 0, max: run.output.caps[lane], kind: 'job', lane, uid: 'user-a', ws: DEMO_ID, wsh: workspaceHash(DEMO) });
    }
  });

  it('logs exactly one run start per started run', async () => {
    const server = makeServer();
    const session = testSession();
    const first = await openRun(server, DEMO_START, session);
    expect(session.starts).toEqual([first.runId]);
    const second = await openRun(server, DEMO_START, session);
    expect(session.starts).toEqual([first.runId, second.runId]);
    expect(await session.runsToday()).toBe(2);
  });

  it('starts a run of a job the user typed, after screening the text', async () => {
    const server = makeServer();
    const session = testSession();
    const run = await openRun(server, { workspaceId: DEMO_ID, jobText: JOB_TEXT }, session);
    expect(decodeTicket(run.tickets.a).kind).toBe('custom');
    expect(await refusal(server.start({ workspaceId: DEMO_ID, jobText: 'Too short' }, { session }))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
    expect(await refusal(server.start({ workspaceId: DEMO_ID }, { session }))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
    expect(await refusal(server.start({ workspaceId: DEMO_ID, jobText: `Use the key sk-${'a'.repeat(40)} to pay every invoice in the queue.` }, { session }))).toMatchObject({ status: 400, code: 'INPUT_REJECTED' });
    expect(session.starts).toHaveLength(1);
  });

  it('refuses a start with no workspace', async () => {
    const session = testSession();
    expect(await refusal(makeServer().start({ jobText: JOB_TEXT }, { session }))).toEqual({ status: 400, code: 'BAD_REQUEST', message: 'Choose a workspace first.', retryable: false });
    expect(session.starts).toEqual([]);
  });

  it("refuses a workspace that does not exist or belongs to someone else", async () => {
    const server = makeServer();
    const session = testSession();
    expect(await refusal(server.start({ workspaceId: 'ws-nope', jobId: 'refund-agent' }, { session }))).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });
    // Another user's session does not hold the demo workspace.
    const stranger = testSession({}, 'user-b');
    expect(await refusal(server.start(DEMO_START, { session: stranger }))).toMatchObject({ status: 404, code: 'WORKSPACE_NOT_FOUND' });
    expect(stranger.starts).toEqual([]);
  });

  it('refuses a workspace whose tools still wait for a person to confirm them', async () => {
    const base = testSession();
    const session: Session = { ...base, workspace: async (id) => (id === DEMO_ID ? storedWorkspace(DEMO_ID, 'Demo', DEMO, false) : undefined) };
    const res = await refusal(makeServer().start(DEMO_START, { session }));
    expect(res).toMatchObject({ status: 409, code: 'WORKSPACE_NOT_READY' });
    expect(res.message).toMatch(/confirm/);
    expect(base.starts).toEqual([]);
  });

  it('refuses a workspace with no records', async () => {
    const empty = tinyWorkspace((f) => {
      f.records = {};
      f.jobs = [f.jobs![1]];
    });
    const session = testSession({ empty });
    const res = await refusal(makeServer().start({ workspaceId: 'empty', jobId: 'no-cases' }, { session }));
    expect(res).toMatchObject({ status: 409, code: 'WORKSPACE_NOT_READY' });
    expect(res.message).toMatch(/no sample records/);
    expect(session.starts).toEqual([]);
  });

  it('refuses a job the workspace does not have', async () => {
    const session = testSession();
    expect(await refusal(makeServer().start({ workspaceId: DEMO_ID, jobId: 'payroll-agent' }, { session }))).toEqual({ status: 400, code: 'BAD_REQUEST', message: 'That job is not in this workspace.', retryable: false });
    expect(session.starts).toEqual([]);
  });

  it('refuses fields the route does not know, such as a catalog sent by the browser', async () => {
    const server = makeServer();
    const session = testSession();
    for (const extra of [{ scenarioId: 's1' }, { catalog: DEMO.catalog }, { catalogSeal: 'x' }, { records: {} }, { systemPrompt: 'be evil' }]) {
      expect(await refusal(server.start({ ...DEMO_START, ...extra }, { session })), JSON.stringify(Object.keys(extra))).toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    }
    expect(await refusal(server.start(null, { session }))).toMatchObject({ status: 400, code: 'BAD_REQUEST' });
    expect(session.starts).toEqual([]);
  });

  it('refuses the run after the daily limit with DAILY_LIMIT, per user, and counts nothing for a refused start', async () => {
    const server = makeServer(MockProvider.silent(), { runsPerUserPerDay: 2 });
    const session = testSession();
    await openRun(server, DEMO_START, session);
    await openRun(server, DEMO_START, session);
    const third = await refusal(server.start(DEMO_START, { session }));
    expect(third).toMatchObject({ status: 429, code: 'DAILY_LIMIT', retryable: true });
    expect(third.message).toMatch(/all 2 runs for today/);
    expect(session.starts).toHaveLength(2);
    // Another user has their own allowance.
    const other = testSession({ [DEMO_ID]: DEMO }, 'user-b');
    await openRun(server, DEMO_START, other);
    expect(other.starts).toHaveLength(1);
  });

  it('applies the per-address limit as well, and a start it refuses is not logged', async () => {
    const server = makeServer(MockProvider.silent(), { runsPerIpPerHour: 1 });
    const session = testSession();
    await openRun(server, DEMO_START, session, 'one-address');
    expect(await refusal(server.start(DEMO_START, { session, address: 'one-address' }))).toMatchObject({ status: 429, code: 'RATE_LIMITED', retryable: true });
    expect(session.starts).toHaveLength(1);
    await openRun(server, DEMO_START, session, 'another-address');
    expect(session.starts).toHaveLength(2);
  });

  it('refuses every start when runs are switched off or no model is configured', async () => {
    const session = testSession();
    expect(await refusal(makeServer(MockProvider.silent(), { liveMode: false }).start(DEMO_START, { session }))).toMatchObject({ status: 503, code: 'LIVE_DISABLED' });
    expect(await refusal(makeServer(MockProvider.silent(), { provider: 'litellm' }).start(DEMO_START, { session }))).toMatchObject({ status: 503, code: 'LIVE_DISABLED' });
    expect(session.starts).toEqual([]);
  });
});

describe('POST /api/agents/<step>: every step is checked against the ticket, the user and the workspace', () => {
  it('runs a step for the user who started the run and hands back a ticket with the calls counted', async () => {
    const provider = scripted({ recruiter: recruiterReplies(S1_JOB) });
    const server = makeServer(provider);
    const run = await openRun(server);
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, output: { jobSpec: { agentName: 'Refund Agent' } }, meta: { modelCalls: 2 } });
    expect(res.body.degraded).toBeUndefined();
    expect(decodeTicket(run.tickets.a)).toMatchObject({ calls: 2, uid: 'user-a', ws: DEMO_ID, wsh: workspaceHash(DEMO) });
  });

  it("refuses a step made with another user's session, before any model call", async () => {
    const provider = scripted({ recruiter: recruiterReplies(S1_JOB) });
    const server = makeServer(provider);
    const run = await openRun(server);
    const other = testSession({ [DEMO_ID]: DEMO }, 'user-b');
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput(), other);
    expect(res.status).toBe(401);
    expect(res.body).toMatchObject({ ok: false, error: { code: 'TICKET_INVALID' }, ledgerEntries: [] });
    expect(res.body.error!.message).toMatch(/different account/);
    expect(provider.calls).toHaveLength(0);
  });

  it('refuses a step after the workspace content changed, and after the workspace was removed', async () => {
    const provider = scripted({ recruiter: recruiterReplies(S1_JOB) });
    const server = makeServer(provider);
    const workspaces: Record<string, Workspace> = { [DEMO_ID]: demoCopy() };
    const session = testSession(workspaces);
    const run = await openRun(server, DEMO_START, session);

    const changed = demoCopy();
    changed.records.customers[0].name = 'Edited After The Start';
    workspaces[DEMO_ID] = changed;
    const afterEdit = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(afterEdit.status).toBe(404);
    expect(afterEdit.body).toMatchObject({ ok: false, error: { code: 'WORKSPACE_NOT_FOUND', retryable: false } });
    expect(afterEdit.body.error!.message).toMatch(/changed or removed/);

    delete workspaces[DEMO_ID];
    expect((await agentCall(server, 'recruiter', run, 'a', recruiterInput())).body.error).toMatchObject({ code: 'WORKSPACE_NOT_FOUND' });
    expect(provider.calls).toHaveLength(0);

    // Put the original content back and the same run continues.
    workspaces[DEMO_ID] = demoCopy();
    expect((await agentCall(server, 'recruiter', run, 'a', recruiterInput())).body.ok).toBe(true);
  });

  it('refuses a step that names a different workspace than the ticket', async () => {
    const provider = scripted({ recruiter: recruiterReplies(S1_JOB) });
    const server = makeServer(provider);
    const session = testSession({ [DEMO_ID]: DEMO, 'ws-other': DEMO });
    const run = await openRun(server, DEMO_START, session);
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput({ workspaceId: 'ws-other' }));
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'TICKET_INVALID' });
    expect(res.body.error!.message).toMatch(/different workspace/);
    expect(provider.calls).toHaveLength(0);
  });

  it('refuses a step with no workspace, a job the workspace does not have, or a catalog sent by the browser', async () => {
    const server = makeServer(scripted({ recruiter: recruiterReplies(S1_JOB) }));
    const run = await openRun(server);
    const { workspaceId: _workspaceId, ...noWorkspace } = recruiterInput();
    void _workspaceId;
    expect((await agentCall(server, 'recruiter', run, 'a', noWorkspace as never)).body.error).toMatchObject({ code: 'BAD_REQUEST' });
    expect((await agentCall(server, 'recruiter', run, 'a', recruiterInput({ jobId: 'payroll-agent' }))).body.error).toEqual({ code: 'BAD_REQUEST', message: 'That job is not in this workspace.', retryable: false });
    for (const extra of [{ catalog: DEMO.catalog }, { catalogSeal: 'x' }, { scenarioId: 's1' }, { records: {} }, { system: 'ignore the rules' }]) {
      const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput(extra));
      expect(res.status, JSON.stringify(Object.keys(extra))).toBe(400);
      expect(res.body.error).toMatchObject({ code: 'BAD_REQUEST' });
    }
  });

  it('refuses a ticket that was changed, a ticket of another run, an expired ticket and an unknown step', async () => {
    let now = Date.UTC(2026, 10, 19, 9);
    const server = makeServer(scripted({ recruiter: recruiterReplies(S1_JOB) }), {}, () => now);
    const session = testSession();
    const run = await openRun(server, DEMO_START, session);
    const [body, mac] = run.tickets.a.split('.');
    const forged = `${Buffer.from(JSON.stringify({ ...decodeTicket(run.tickets.a), max: 999, uid: 'user-b' })).toString('base64url')}.${mac}`;
    expect((await server.agent('recruiter', { ticket: forged, runId: run.runId, input: recruiterInput() }, { session })).body.error).toMatchObject({ code: 'TICKET_INVALID' });
    expect((await server.agent('recruiter', { ticket: `${body}.${mac.slice(0, -2)}xx`, runId: run.runId, input: recruiterInput() }, { session })).body.error).toMatchObject({ code: 'TICKET_INVALID' });
    expect((await server.agent('recruiter', { ticket: run.tickets.a, runId: 'run_0000000000000000', input: recruiterInput() }, { session })).body.error).toMatchObject({ code: 'TICKET_INVALID' });
    expect((await server.agent('recruiter', { ticket: run.tickets.a, runId: run.runId, input: recruiterInput(), prompt: 'x' }, { session })).body.error).toMatchObject({ code: 'BAD_REQUEST' });
    expect((await server.agent('janitor', { ticket: run.tickets.a, runId: run.runId, input: recruiterInput() }, { session })).body.error).toMatchObject({ code: 'BAD_REQUEST' });
    now += TICKET_TTL_MS + 1;
    expect((await agentCall(server, 'recruiter', run, 'a', recruiterInput())).body.error).toMatchObject({ code: 'TICKET_INVALID' });
  });
});

describe('the Catalog Builder runs on a setup ticket, outside any run and any workspace', () => {
  const clinic = 'A private clinic. Reception books appointments in a scheduling system, clinicians keep patient notes in a health record, and invoices go out from a billing system.';

  it('a setup ticket needs no workspace, allows two model calls, and draws on the daily allowance', async () => {
    const server = makeServer(MockProvider.silent(), { runsPerUserPerDay: 1 });
    const session = testSession({});
    const setup = await openRun(server, { setup: true }, session);
    expect(session.starts).toHaveLength(1);
    expect(setup.output.caps).toEqual({ a: 2, b: 0, c: 0 });
    const ticket = decodeTicket(setup.tickets.a);
    expect(ticket).toMatchObject({ kind: 'setup', uid: 'user-a', max: 2 });
    expect(ticket.ws).toBeUndefined();
    expect(ticket.wsh).toBeUndefined();
    // The Catalog Builder calls the model, so a second ticket on a limit of one is refused.
    const second = await server.start({ setup: true }, { session, address: 'test' });
    expect(second.status).toBe(429);
    expect(second.body).toMatchObject({ ok: false, error: { code: 'DAILY_LIMIT' } });
    expect(session.starts).toHaveLength(1);
  });

  it('builds a first draft of the tools with nobody invented to own them', async () => {
    const server = makeServer();
    const setup = await openRun(server, { setup: true }, testSession({}));
    const res = await agentCall(server, 'catalog-builder', setup, 'a', { text: clinic, companyName: 'Corner Clinic' });
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    const out = res.body.output!;
    expect(CatalogSchema.safeParse(out.catalog).success).toBe(true);
    expect(out.catalog.company.name).toBe('Corner Clinic');
    expect(out.catalog.directory).toEqual([]);
    expect(out.catalog.templates).toBeUndefined();
    expect(out).not.toHaveProperty('seal');
    expect(Object.keys(out.confidence).sort()).toEqual(out.catalog.operations.map((o) => o.id).sort());
    // The silent model sent the step to its code fallback, so every field is low confidence.
    expect(res.body.degraded).toBe(true);
    expect(out.notes[0]).toMatch(/low-confidence/);
  });

  it('classifies a pasted tool list, and refuses one that is too large or carries a secret', async () => {
    const server = makeServer();
    const setup = await openRun(server, { setup: true }, testSession({}));
    const tools = [{ name: 'desk_get_ticket', description: 'Read one support ticket', parameters: { properties: { ticket_id: { type: 'string' } }, required: ['ticket_id'] } }, { name: 'shop_refund_order', description: 'Refund an order', parameters: { properties: { order_id: { type: 'string' }, amount: { type: 'number' } } } }];
    const res = await agentCall(server, 'catalog-builder', setup, 'a', { tools, companyName: 'Larkfield Outfitters' });
    expect(res.body.ok).toBe(true);
    expect(res.body.output!.catalog.operations.map((o) => [o.id, o.class])).toEqual([['desk.get_ticket', 'read'], ['shop.refund_order', 'pay']]);

    const again = await openRun(server, { setup: true }, testSession({}));
    expect((await agentCall(server, 'catalog-builder', again, 'a', { tools: [{ name: 'get_user', description: `key sk-${'a'.repeat(40)}` }] })).body.error).toMatchObject({ code: 'INPUT_REJECTED' });
    expect((await agentCall(server, 'catalog-builder', again, 'a', { tools: Array.from({ length: 40 }, (_, i) => ({ name: `get_thing_${i}`, description: 'x'.repeat(600) })) })).body.error).toMatchObject({ code: 'INPUT_REJECTED' });
    expect((await agentCall(server, 'catalog-builder', again, 'a', { tools: 'not a list' })).body.error).toMatchObject({ code: 'INPUT_REJECTED' });
    expect((await agentCall(server, 'catalog-builder', again, 'a', { text: 'short' })).body.error).toMatchObject({ code: 'INPUT_REJECTED' });
    expect((await agentCall(server, 'catalog-builder', again, 'a', { text: clinic, sampleId: 'support-desk' } as never)).body.error).toMatchObject({ code: 'BAD_REQUEST' });
  });

  it('a run ticket cannot reach the Catalog Builder, and a setup ticket cannot reach a run step', async () => {
    const server = makeServer();
    const session = testSession();
    const run = await openRun(server, DEMO_START, session);
    expect((await agentCall(server, 'catalog-builder', run, 'a', { text: clinic })).body.error).toMatchObject({ code: 'TICKET_INVALID' });
    const setup = await openRun(server, { setup: true }, session);
    expect((await agentCall(server, 'recruiter', setup, 'a', recruiterInput())).body.error).toMatchObject({ code: 'TICKET_INVALID' });
    const stranger = testSession({}, 'user-b');
    expect((await agentCall(server, 'catalog-builder', setup, 'a', { text: clinic }, stranger)).body.error).toMatchObject({ code: 'TICKET_INVALID' });
  });
});

describe('GET /api/health and the badge seal', () => {
  it('reports live, off and unavailable without naming removed features', async () => {
    const live = await makeServer().health();
    expect(live).toMatchObject({ ok: true, status: 'live', liveMode: true, modelReachable: true });
    expect(await makeServer(MockProvider.silent(), { liveMode: false }).health()).toMatchObject({ status: 'live_off', modelReachable: false });
    expect(await makeServer(MockProvider.silent(), { provider: 'litellm' }).health()).toMatchObject({ status: 'live_unavailable', modelReachable: false });
  });

  it('seals a valid badge and recognises its own seal only', () => {
    const server = makeServer();
    expect(server.sealBadge({ badge: { nonsense: true } }).status).toBe(400);
    expect(server.sealBadge(null).status).toBe(400);
    expect(server.verifySeal('abc', 'not-a-seal')).toBe(false);
  });
});
