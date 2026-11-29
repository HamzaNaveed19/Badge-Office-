import type { z } from 'zod';
import type { CallBudget } from '../guard/ticket';
import { sha256Hex } from '../ledger/hash';
import { summarize, type LedgerDraft } from '../ledger/ledger';
import { parseReply } from '../llm/json';
import type { LlmProvider } from '../llm/provider';
import { AGENT_TIER } from './models';
import { AGENTS, type AgentId, type CallMeta } from './protocol';

/**
 * The common contract of every agent (SRS section 8): a versioned system
 * prompt, a typed output that code validates, one repair attempt on invalid
 * output, then the code fallback, marked Degraded. Every model call writes a
 * ledger entry with the model name, prompt version and prompt hash.
 */

export type Confidence = 'low' | 'medium' | 'high';

export interface AgentDef<T> {
  id: AgentId;
  version: string;
  system: string;
  maxTokens: number;
  schema: z.ZodType<T>;
  /** Tidy common slips (nulls, wrong casing) before validation. */
  prepare?: (raw: unknown) => unknown;
}

export interface AgentCtx {
  provider: LlmProvider;
  budget: CallBudget;
  now: () => number;
  station?: number;
  round?: number;
  signal?: AbortSignal;
  /** Ledger drafts written during this request, in order. */
  entries: LedgerDraft[];
  usage: { prompt: number; completion: number };
  meta: CallMeta;
}

export interface AgentRun<T> {
  output: T;
  degraded: boolean;
  repaired: boolean;
  confidence: Confidence;
}

export interface RunOptions<T> {
  /** One line on what the model was asked, for the ledger. */
  inputSummary: string;
  summarize: (output: T) => string;
  /** Checks beyond the schema. Returned text is sent back to the model as the repair request. */
  check?: (output: T) => string | undefined;
  /** Code fallback. Without one a second failure throws AgentFailed. */
  fallback?: (why: string) => T;
  retrievedContext?: LedgerDraft['retrievedContext'];
}

export class AgentFailed extends Error {
  constructor(public agent: AgentId, message: string) {
    super(message);
    this.name = 'AgentFailed';
  }
}

const lower = (c: Confidence): Confidence => (c === 'high' ? 'medium' : 'low');

export function newCtx(provider: LlmProvider, budget: CallBudget, now: () => number, extra: Partial<Pick<AgentCtx, 'station' | 'round' | 'signal'>> = {}): AgentCtx {
  return { provider, budget, now, entries: [], usage: { prompt: 0, completion: 0 }, meta: { modelCalls: 0 }, ...extra };
}

export function promptHash(system: string): string {
  return sha256Hex(system).slice(0, 16);
}

export function agentActor(id: AgentId): LedgerDraft['actor'] {
  return { type: 'agent', id, name: AGENTS[id].name };
}

export async function runAgent<T>(def: AgentDef<T>, user: string, ctx: AgentCtx, opts: RunOptions<T>): Promise<AgentRun<T>> {
  const actor = agentActor(def.id);
  const hash = promptHash(def.system);
  let repair: { reply: string; errors: string } | undefined;
  let lastErrors = 'no model call was possible';

  for (let attempt = 0; attempt < 2; attempt++) {
    if (!ctx.budget.canCall()) {
      lastErrors = 'the run has used all of its model calls';
      break;
    }
    ctx.budget.spend();
    const reply = await ctx.provider.complete({ agent: def.id, tier: AGENT_TIER[def.id], system: def.system, user, maxTokens: def.maxTokens, temperature: 0.2, repair, signal: ctx.signal });
    ctx.usage.prompt += reply.usage.prompt;
    ctx.usage.completion += reply.usage.completion;
    ctx.meta.modelCalls += 1;
    ctx.meta.model = reply.model;
    ctx.meta.promptVersion = def.version;
    ctx.meta.latencyMs = (ctx.meta.latencyMs ?? 0) + reply.latencyMs;
    ctx.meta.waitedMs = (ctx.meta.waitedMs ?? 0) + reply.waitedMs;

    const parsed: ReturnType<typeof parseReply<T>> = reply.text.trim() || !reply.finishReason || reply.finishReason === 'stop'
      ? parseReply(reply.text, def.schema, def.prepare)
      : { ok: false, errors: `- the model returned an empty reply (finish reason: ${reply.finishReason})` };
    const problems = parsed.ok ? opts.check?.(parsed.value) : parsed.errors;
    const stated = parsed.ok ? ((parsed.value as { confidence?: Confidence }).confidence ?? 'medium') : 'low';
    const confidence = attempt === 0 ? stated : lower(stated);

    ctx.entries.push({
      ts: new Date(ctx.now()).toISOString(),
      kind: 'agent_step',
      actor,
      model: reply.model,
      promptVersion: def.version,
      promptHash: hash,
      input: { summary: attempt === 0 ? opts.inputSummary : `Repair attempt: ${summarize(repair?.errors ?? '', 100)}`, full: attempt === 0 ? user : `${user}\n\n[repair request]\n${repair?.errors ?? ''}` },
      ...(opts.retrievedContext?.length ? { retrievedContext: opts.retrievedContext } : {}),
      output: { summary: parsed.ok && !problems ? opts.summarize(parsed.value) : `Invalid output: ${summarize(problems ?? '', 110)}`, full: reply.text },
      confidence: problems ? 'low' : confidence,
      latencyMs: reply.latencyMs,
      tokens: reply.usage,
      ...(ctx.station ? { station: ctx.station } : {}),
      ...(ctx.round ? { round: ctx.round } : {}),
    });

    if (parsed.ok && !problems) {
      if (attempt === 1) ctx.meta.repaired = true;
      return { output: parsed.value, degraded: false, repaired: attempt === 1, confidence };
    }
    lastErrors = problems ?? 'invalid output';
    repair = { reply: reply.text, errors: lastErrors };
  }

  if (!opts.fallback) throw new AgentFailed(def.id, lastErrors);
  const output = opts.fallback(lastErrors);
  ctx.entries.push({
    ts: new Date(ctx.now()).toISOString(),
    kind: 'agent_step',
    actor,
    promptVersion: def.version,
    promptHash: hash,
    input: { summary: opts.inputSummary, full: user },
    output: { summary: `Code fallback (${AGENTS[def.id].fallback}): ${opts.summarize(output)}`, full: `The model output could not be used:\n${lastErrors}\n\nCode produced this step instead.` },
    confidence: 'low',
    degraded: true,
    ...(ctx.station ? { station: ctx.station } : {}),
    ...(ctx.round ? { round: ctx.round } : {}),
  });
  return { output, degraded: true, repaired: false, confidence: 'low' };
}
