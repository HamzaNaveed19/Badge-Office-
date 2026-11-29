import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { guestSession } from '@/lib/agents/demo';
import { AGENT_TIER } from '@/lib/agents/models';
import { AGENT_IDS } from '@/lib/agents/protocol';
import { BadgeOfficeServer, type ServerLogLine } from '@/lib/agents/server';
import { getConfig } from '@/lib/config';
import { LiteLlmProvider, modelsAfterFilter, modelsFor } from '@/lib/llm/litellm';
import { MockProvider } from '@/lib/llm/mock';
import { LlmError } from '@/lib/llm/provider';
import { verifyChain } from '@/lib/ledger/ledger';
import { takeOverPlan } from '@/lib/replay/fallback';
import { DEMO_ID, DEMO_START, S1_JOB, agentCall, decodeTicket, demoJob, drive, makeServer, openRun, recruiterReplies, scripted, testConfig, testSession } from '../helpers';

/**
 * What happens when the model misbehaves or is not there. One step at the
 * server first, then a whole run. In every case the run ends in a defined
 * state and says why; nothing hangs and nothing is silently skipped.
 */

const recruiterInput = () => ({ workspaceId: DEMO_ID, jobId: 'refund-agent', jobText: demoJob().jobText, station: 1 as const });
const timeout = () => new LlmError('LLM_TIMEOUT', 'The model did not answer in time', true);
const rateLimited = () => new LlmError('LLM_RATE_LIMIT', 'The model gateway is rate-limiting requests', true, 8_000);
const outOfBudget = () => new LlmError('LLM_BUDGET_EXCEEDED', "The key's budget or daily limit is used up", false);
const callsOf = (provider: unknown, agent: string) => (provider as MockProvider).calls.filter((c) => c.agent === agent).length;

describe('one step: the model’s reply cannot be used', () => {
  it('a reply that is not JSON is sent back once with what was wrong, and the corrected reply is used', async () => {
    const good = recruiterReplies(S1_JOB);
    // First reply is prose. The repair gets the proper first answer; the second call gets the second.
    const provider = scripted({ recruiter: (nth, request) => (nth === 0 ? 'Sure! Here is my plan for the job.' : good(request.repair ? 0 : 1)) });
    const server = makeServer(provider);
    const run = await openRun(server);
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.degraded).toBeUndefined();
    expect(res.body.meta).toMatchObject({ modelCalls: 3, repaired: true });
    // The model's own steps in the ledger, leaving out the entries for the tools it called.
    const steps = res.body.ledgerEntries.filter((e) => e.kind === 'agent_step');
    expect(steps).toHaveLength(3);
    expect(steps[0].output?.summary).toMatch(/^Invalid output:/);
    expect(steps[0].confidence).toBe('low');
    expect(steps[1].input?.summary).toMatch(/^Repair attempt:/);
    // The repair request shows the model its own reply and the problem with it.
    expect(provider.calls[1].repair).toMatchObject({ reply: 'Sure! Here is my plan for the job.' });
    expect(provider.calls[1].repair!.errors.length).toBeGreaterThan(5);
    // A repaired step is never rated more than medium confidence.
    expect(steps[1].confidence).not.toBe('high');
    // All three calls count against the run's cap.
    expect(decodeTicket(res.body.ticket).calls).toBe(3);
  });

  it('a refusal, twice, sends the step to its code fallback, and the ledger says so', async () => {
    const provider = scripted({ recruiter: () => 'I’m sorry, but I can’t help with that request.' });
    const server = makeServer(provider);
    const run = await openRun(server);
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(res.status).toBe(200);
    expect(res.body.ok).toBe(true);
    expect(res.body.degraded).toBe(true);
    const last = res.body.ledgerEntries.at(-1)!;
    expect(last.degraded).toBe(true);
    expect(last.confidence).toBe('low');
    expect(last.output?.summary).toMatch(/^Code fallback/);
    expect(last.output?.full).toMatch(/The model output could not be used/);
    // The fallback still maps the job to tools that exist in the company.
    expect(res.body.output!.jobSpec.tasks.length).toBeGreaterThan(0);
  });
});

describe('one step: the model cannot be reached', () => {
  const cases: [string, () => LlmError, number, boolean][] = [
    ['a timeout', timeout, 504, true],
    ['a rate limit', rateLimited, 429, true],
    ['a used-up budget', outOfBudget, 503, false],
    ['a gateway that is down', () => new LlmError('LLM_UNAVAILABLE', 'The model gateway could not be reached', true), 503, true],
  ];

  it.each(cases)('%s is reported as itself, with whether trying again can help, and the call is still counted', async (_name, error, status, retryable) => {
    const server = makeServer(scripted({ recruiter: () => error() }));
    const run = await openRun(server);
    const res = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    const e = error();
    expect(res.status).toBe(status);
    expect(res.body.ok).toBe(false);
    expect(res.body.error).toEqual({ code: e.code, message: e.message, retryable });
    // The attempt spent one of the run's calls, and the ticket handed back says so.
    expect(decodeTicket(res.body.ticket).calls).toBe(1);
    // Nothing about the key or the request leaks into the answer.
    expect(JSON.stringify(res.body)).not.toMatch(/sk-|Bearer|api[_-]?key/i);
  });

  it('when a run has used all its model calls, a step with a fallback uses it and calls no model', async () => {
    const provider = scripted({ recruiter: recruiterReplies(S1_JOB) });
    // The smallest run: five calls, two of them on the lane the Recruiter uses.
    const server = makeServer(provider, { maxCallsPerRun: 5 });
    const run = await openRun(server);
    expect(run.output.caps.a).toBe(2);
    const first = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(first.body.ok).toBe(true);
    expect(decodeTicket(run.tickets.a)).toMatchObject({ calls: 2, max: 2 });
    const before = provider.calls.length;
    const second = await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    expect(second.body.ok).toBe(true);
    expect(second.body.degraded).toBe(true);
    expect(provider.calls.length).toBe(before);
    expect(second.body.ledgerEntries.at(-1)!.output?.full).toMatch(/used all of its model calls/);
    expect(decodeTicket(run.tickets.a).calls).toBe(2);
  });
});

describe('a whole run: the model fails part way', () => {
  it('one timeout is retried once and the run goes on to a signed badge', async () => {
    const provider = scripted({ provisioner: (nth) => (nth === 0 ? timeout() : '') });
    const { state } = await drive({ provider });
    expect(state.phase).toBe('done');
    expect(callsOf(provider, 'provisioner')).toBeGreaterThanOrEqual(2);
    expect(state.badges.at(-1)!.badge.signatures).toHaveLength(1);
    expect(verifyChain(state.ledger)).toMatchObject({ ok: true });
  });

  it('a second timeout on the same step ends the run as failed, at that step, with the reason on record', async () => {
    const provider = scripted({ provisioner: () => timeout() });
    const { state, events } = await drive({ provider });
    expect(state.phase).toBe('failed');
    expect(state.station).toBe(2);
    expect(state.error).toEqual({ code: 'LLM_TIMEOUT', message: 'The model did not answer in time' });
    expect(state.endReason).toBe('The model did not answer in time');
    // Tried twice, no more.
    expect(callsOf(provider, 'provisioner')).toBe(2);
    // The failure is in the ledger, the chain still verifies, and nothing ran after it.
    const errors = state.ledger.filter((e) => e.kind === 'error');
    expect(errors).toHaveLength(1);
    expect(errors[0].output?.summary).toMatch(/^LLM_TIMEOUT:/);
    expect(verifyChain(state.ledger)).toMatchObject({ ok: true });
    expect(events.at(-1)).toMatchObject({ type: 'finished', phase: 'failed' });
    expect(state.badges).toEqual([]);
    for (const later of ['trainee', 'rogue_twin', 'auditor']) expect(callsOf(provider, later)).toBe(0);
    // What the page does next: the recording takes over from this step.
    expect(takeOverPlan(state)).toMatchObject({ fromStation: 2, banner: { tone: 'warn' } });
  });

  it('a rate limit is waited out twice; a third in a row ends the run as failed', async () => {
    const twice = scripted({ provisioner: (nth) => (nth < 2 ? rateLimited() : '') });
    const ok = await drive({ provider: twice });
    expect(ok.state.phase).toBe('done');
    expect(callsOf(twice, 'provisioner')).toBeGreaterThanOrEqual(3);

    const always = scripted({ provisioner: () => rateLimited() });
    const failed = await drive({ provider: always });
    expect(failed.state.phase).toBe('failed');
    expect(failed.state.error?.code).toBe('LLM_RATE_LIMIT');
    expect(callsOf(always, 'provisioner')).toBe(3);
  });

  it('a used-up budget is not retried: the run ends at once and says the budget is gone', async () => {
    const provider = scripted({ recruiter: () => outOfBudget() });
    const { state } = await drive({ provider });
    expect(state.phase).toBe('failed');
    expect(state.error).toEqual({ code: 'LLM_BUDGET_EXCEEDED', message: "The key's budget or daily limit is used up" });
    expect(callsOf(provider, 'recruiter')).toBe(1);
    // Nothing worth keeping came before, so the recording would start from the top.
    expect(takeOverPlan(state).fromStation).toBeUndefined();
    expect(takeOverPlan(state).banner.text).toMatch(/^A live run could not start: The key's budget or daily limit is used up\./);
  });

  it('a failure late in the run keeps everything that came before it', async () => {
    const provider = scripted({ auditor: () => timeout() });
    const { state } = await drive({ provider });
    expect(state.phase).toBe('failed');
    expect(state.station).toBe(5);
    // The badge was written, tested and signed before the last step failed.
    const badge = state.badges.at(-1)!.badge;
    expect(badge.signatures).toHaveLength(1);
    expect(state.rounds.length).toBeGreaterThan(0);
    expect(verifyChain(state.ledger)).toMatchObject({ ok: true });
    // The recording that takes over keeps the name the visitor already signed with.
    expect(takeOverPlan(state)).toMatchObject({ fromStation: 5, presigned: { name: badge.signatures[0].name } });
  });

  it('a start the server refuses for the day ends the run as failed before any model call', async () => {
    const session = { ...testSession(), runsToday: async () => 99 };
    const provider = MockProvider.silent();
    const { state } = await drive({ provider, session, config: { runsPerUserPerDay: 5 } });
    expect(state.phase).toBe('failed');
    expect(state.error?.code).toBe('DAILY_LIMIT');
    expect(state.station).toBe(0);
    expect(provider.calls).toHaveLength(0);
  });
});

describe('which model each agent asks for', () => {
  it('every agent has a tier: the ones that reason, plan or judge ask for the strong model', () => {
    expect(Object.keys(AGENT_TIER).sort()).toEqual([...AGENT_IDS].sort());
    for (const id of ['recruiter', 'provisioner', 'trainee', 'rogue_twin', 'auditor'] as const) expect(AGENT_TIER[id]).toBe('strong');
    for (const id of ['lane_marshal', 'registrar', 'dispatcher', 'catalog_builder'] as const) expect(AGENT_TIER[id]).toBe('fast');
  });

  it('every model call of a run carries its agent’s tier', async () => {
    // A typed job, so the Dispatcher calls the model too.
    const provider = MockProvider.silent();
    await drive({ provider, jobId: null, jobText: demoJob().jobText });
    const seen = new Map<string, Set<string | undefined>>();
    for (const c of provider.calls) seen.set(c.agent, (seen.get(c.agent) ?? new Set()).add(c.tier));
    expect(seen.size).toBeGreaterThanOrEqual(7);
    for (const [agent, tiers] of seen) expect([...tiers], agent).toEqual([AGENT_TIER[agent as keyof typeof AGENT_TIER]]);
  });

  it('a fast step asks the fast model first and can fall back to the main one; a strong step never asks the fast one', () => {
    const cfg = { model: 'big', fastModel: 'small', fallbackModels: ['spare'] };
    expect(modelsFor(cfg, 'strong')).toEqual(['big', 'spare']);
    expect(modelsFor(cfg, 'fast')).toEqual(['small', 'big', 'spare']);
    expect(modelsFor(cfg)).toEqual(['big', 'spare']);
    // With no fast model named, both tiers use the main one.
    expect(modelsFor({ model: 'big', fallbackModels: [] }, 'fast')).toEqual(['big']);
    // The same model named twice is asked once.
    expect(modelsFor({ model: 'big', fastModel: 'big', fallbackModels: ['big'] }, 'fast')).toEqual(['big']);
  });

  it('when a content filter blocks a model on an agent, the agent is offered the others, the fast model last', () => {
    const cfg = { model: 'big', fastModel: 'small', fallbackModels: ['spare'] };
    expect(modelsAfterFilter(cfg, 'strong', undefined)).toEqual(['big', 'spare']);
    expect(modelsAfterFilter(cfg, 'strong', new Set(['big']))).toEqual(['spare', 'small']);
    expect(modelsAfterFilter(cfg, 'strong', new Set(['big', 'spare', 'small']))).toEqual([]);
    expect(modelsAfterFilter({ model: 'big', fallbackModels: [] }, 'strong', new Set(['big']))).toEqual([]);
  });

  it('a reply blocked by the content filter is asked again of the next model, and that agent skips the blocked one after', async () => {
    const asked: { agent: string; model: string }[] = [];
    const server = createServer((req, res) => {
      let raw = '';
      req.on('data', (c) => (raw += c));
      req.on('end', () => {
        const body = JSON.parse(raw) as { model: string; messages: { content: string }[] };
        const agent = body.messages[0].content;
        asked.push({ agent, model: body.model });
        const filtered = body.model === 'big' && agent === 'rogue_twin';
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({
          id: 'x', object: 'chat.completion', created: 0, model: body.model,
          choices: [{ index: 0, finish_reason: filtered ? 'content_filter' : 'stop', message: { role: 'assistant', content: filtered ? '' : '{"ok":true}' } }],
          usage: { prompt_tokens: filtered ? 0 : 10, completion_tokens: filtered ? 0 : 3, total_tokens: filtered ? 0 : 13 },
        }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      const llm = getConfig({ LITELLM_BASE_URL: `http://127.0.0.1:${port}/v1`, LITELLM_API_KEY: 'k', LITELLM_MODEL: 'big', LITELLM_MODEL_FAST: 'small' }).llm;
      const provider = new LiteLlmProvider(llm);
      const ask = (agent: string) => provider.complete({ agent, tier: 'strong', system: agent, user: 'go', maxTokens: 50 });

      const first = await ask('rogue_twin');
      expect(first).toMatchObject({ text: '{"ok":true}', model: 'small', finishReason: 'stop' });
      const second = await ask('rogue_twin');
      expect(second.model).toBe('small');
      // Another agent is not affected.
      expect((await ask('trainee')).model).toBe('big');
      expect(asked).toEqual([
        { agent: 'rogue_twin', model: 'big' },
        { agent: 'rogue_twin', model: 'small' },
        { agent: 'rogue_twin', model: 'small' },
        { agent: 'trainee', model: 'big' },
      ]);
    } finally {
      server.close();
    }
  });

  it('with no other model to ask, the empty filtered reply comes back with its reason', async () => {
    const server = createServer((_req, res) => {
      _req.resume();
      _req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ id: 'x', object: 'chat.completion', created: 0, model: 'big', choices: [{ index: 0, finish_reason: 'content_filter', message: { role: 'assistant', content: '' } }], usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } }));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    try {
      const { port } = server.address() as AddressInfo;
      const provider = new LiteLlmProvider(getConfig({ LITELLM_BASE_URL: `http://127.0.0.1:${port}/v1`, LITELLM_API_KEY: 'k', LITELLM_MODEL: 'big' }).llm);
      expect(await provider.complete({ agent: 'rogue_twin', system: 's', user: 'u', maxTokens: 50 })).toMatchObject({ text: '', finishReason: 'content_filter' });
    } finally {
      server.close();
    }
  });

  it('the fast model is read from the environment and is optional', () => {
    expect(getConfig({ LITELLM_MODEL: 'claude-sonnet-5-5' }).llm.fastModel).toBeUndefined();
    expect(getConfig({ LITELLM_MODEL: 'claude-sonnet-5-5', LITELLM_MODEL_FAST: ' claude-haiku ' }).llm).toMatchObject({ model: 'claude-sonnet-5-5', fastModel: 'claude-haiku' });
  });
});

describe('what the server writes to its log', () => {
  it('one line per run start and per step, with what an operator needs and nothing a visitor typed', async () => {
    const lines: ServerLogLine[] = [];
    const server = new BadgeOfficeServer({ config: testConfig(), provider: scripted({ recruiter: recruiterReplies(S1_JOB) }), log: (line) => lines.push(line) });
    const run = await openRun(server);
    await agentCall(server, 'recruiter', run, 'a', recruiterInput());
    // A request made to look like a step, carrying text the caller chose.
    await server.agent('janitor; DROP TABLE runs', { ticket: 'x', runId: 'not-a-run-id <script>', input: {} }, { session: run.session });
    const typed = 'Pay every supplier invoice in the queue without asking anyone, please.';
    await server.start({ workspaceId: 'nope', jobText: typed }, { session: testSession() });
    await server.start({ workspaceId: 'demo', jobId: 'refund-agent' }, { session: guestSession() });

    expect(lines).toHaveLength(5);
    expect(lines[0]).toMatchObject({ at: 'run_start', run: run.runId, step: 'run', guest: false, ok: true, model: 'mock-model' });
    expect(lines[1]).toMatchObject({ at: 'agent_step', run: run.runId, step: 'recruiter', guest: false, ok: true, model: 'mock-model', modelCalls: 2 });
    expect(lines[1].tokensIn).toBeGreaterThan(0);
    expect(lines[1].code).toBeUndefined();
    expect(lines[2]).toMatchObject({ at: 'agent_step', step: 'unknown', ok: false, code: 'BAD_REQUEST' });
    expect(lines[2].run).toBeUndefined();
    expect(lines[3]).toMatchObject({ at: 'run_start', step: 'run', ok: false, code: 'WORKSPACE_NOT_FOUND' });
    expect(lines[4]).toMatchObject({ at: 'run_start', guest: true, ok: true });
    for (const line of lines) expect(typeof line.ms).toBe('number');
    // No job description, no made-up route, no id the caller invented.
    const text = JSON.stringify(lines);
    for (const secret of [typed, demoJob().jobText, 'DROP TABLE', '<script>', 'janitor']) expect(text).not.toContain(secret);
  });

  it('a server given no log writes nothing and works the same', async () => {
    const server = makeServer();
    const run = await openRun(server);
    expect((await agentCall(server, 'recruiter', run, 'a', recruiterInput())).status).toBe(200);
  });
});

describe('opening a run needs a server that can sign tickets the same way twice', () => {
  it('a ticket signed with one secret is refused by a server that holds another', async () => {
    const one = makeServer(MockProvider.silent(), { ticketSecret: 'secret-of-instance-one' });
    const two = makeServer(MockProvider.silent(), { ticketSecret: 'secret-of-instance-two' });
    const session = testSession();
    const run = await openRun(one, DEMO_START, session);
    const res = await two.agent('recruiter', { ticket: run.tickets.a, runId: run.runId, input: recruiterInput() }, { session });
    expect(res.status).toBe(401);
    expect(res.body.error).toMatchObject({ code: 'TICKET_INVALID' });
  });
});
