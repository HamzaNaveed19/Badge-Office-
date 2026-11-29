import OpenAI from 'openai';
import type { AppConfig } from '../config';
import { parseRetryAfter, sleep, TokenLimiter } from './limiter';
import { estimateTokens, LlmError, toMessages, type LlmProvider, type LlmReply, type LlmRequest, type ModelTier } from './provider';

/**
 * LiteLLM through the openai package (SRS section 7). Works against any
 * OpenAI-compatible endpoint. Server only: this file holds the API key.
 */

const MAX_RATE_RETRIES = 4;
const MAX_WAIT_MS = 100_000;

type Outcome = { kind: 'error'; error: LlmError } | { kind: 'retry' } | { kind: 'reply'; text: string };

/**
 * The models a call may go to, in order of preference. A fast step asks the
 * fast model first and falls back to the main one, so a deployment that has no
 * fast model, or whose fast model is busy, still completes the step.
 */
export function modelsFor(cfg: Pick<AppConfig['llm'], 'model' | 'fastModel' | 'fallbackModels'>, tier: ModelTier = 'strong'): string[] {
  const main = cfg.model ?? 'unset';
  const ordered = tier === 'fast' && cfg.fastModel ? [cfg.fastModel, main, ...cfg.fallbackModels] : [main, ...cfg.fallbackModels];
  return [...new Set(ordered)];
}

/**
 * The models left for an agent once some have filtered its requests. A gateway's
 * content filter can block one model on an agent's prompt and pass another, so
 * the fast model, when there is one, is a last resort for any tier.
 */
export function modelsAfterFilter(cfg: Pick<AppConfig['llm'], 'model' | 'fastModel' | 'fallbackModels'>, tier: ModelTier, blocked: ReadonlySet<string> | undefined): string[] {
  const usual = modelsFor(cfg, tier);
  if (!blocked?.size) return usual;
  return [...new Set([...usual, ...(cfg.fastModel ? [cfg.fastModel] : [])])].filter((m) => !blocked.has(m));
}

export class LiteLlmProvider implements LlmProvider {
  readonly name = 'litellm';
  private client: OpenAI;
  private limiter = new TokenLimiter();
  private noReasoning = new Set<string>();
  private noJsonMode = new Set<string>();
  /** Models whose daily allowance is used up, and when to try them again. */
  private exhausted = new Map<string, number>();
  /** Per agent, the models whose content filter blocked its prompt. */
  private filtered = new Map<string, Set<string>>();
  private lastPing?: { at: number; result: { ok: boolean; detail?: string } };

  constructor(private cfg: AppConfig['llm']) {
    this.client = new OpenAI({ baseURL: cfg.baseUrl, apiKey: cfg.apiKey ?? 'missing', maxRetries: 0, timeout: cfg.timeoutMs });
  }

  model(): string {
    return this.cfg.model ?? 'unset';
  }

  private scrub(message: string): string {
    return this.cfg.apiKey ? message.split(this.cfg.apiKey).join('[redacted]') : message;
  }

  /** The model a fast step asks first, when the deployment has one. */
  fastModel(): string | undefined {
    return this.cfg.fastModel;
  }

  /** The preferred model for this tier, unless it must wait noticeably longer than another on the same key. */
  private pick(need: number, tier: ModelTier, agent: string): { model: string; wait: number } | undefined {
    const now = Date.now();
    const models = modelsAfterFilter(this.cfg, tier, this.filtered.get(agent)).filter((m) => (this.exhausted.get(m) ?? 0) <= now);
    if (models.length === 0) return undefined;
    const waits = models.map((model) => ({ model, wait: this.limiter.waitFor(model, need) }));
    if (waits[0].wait <= 4_000) return waits[0];
    return waits.reduce((best, w) => (w.wait < best.wait ? w : best), waits[0]);
  }

  private classify(err: unknown, model: string): Outcome {
    if (err instanceof OpenAI.APIConnectionTimeoutError) return { kind: 'error', error: new LlmError('LLM_TIMEOUT', 'The model did not answer in time', true) };
    if (err instanceof OpenAI.APIUserAbortError) return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', 'The call was cancelled', false) };
    if (err instanceof OpenAI.APIConnectionError) return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', 'The model gateway could not be reached', true) };
    if (err instanceof OpenAI.APIError) {
      const message = this.scrub(err.message ?? '');
      const status = err.status ?? 0;
      const budget = /budget|quota|exceededbudget|spend limit|per day|\bTPD\b|\bRPD\b/i.test(message);
      if (status === 429) {
        const retryAfter = parseRetryAfter(err.headers?.get('retry-after'), message);
        if (budget && (retryAfter === undefined || retryAfter > 90_000)) {
          console.warn(`[llm] daily limit or budget reached on ${model}: ${message.slice(0, 240)}`);
          return { kind: 'error', error: new LlmError('LLM_BUDGET_EXCEEDED', "The key's budget or daily limit is used up", false, retryAfter ?? 3_600_000) };
        }
        console.warn(`[llm] rate limited on ${model}: ${message.slice(0, 240)}`);
        // A request larger than the model's whole per-minute allowance will never fit: stop offering it to that model.
        if (/request too large/i.test(message)) return { kind: 'error', error: new LlmError('LLM_RATE_LIMIT', 'The request is larger than this model allows per minute', true, 600_000) };
        return { kind: 'error', error: new LlmError('LLM_RATE_LIMIT', 'The model gateway is rate-limiting requests', true, retryAfter ?? 8_000) };
      }
      if (status === 400) {
        if (budget) return { kind: 'error', error: new LlmError('LLM_BUDGET_EXCEEDED', "The key's budget is used up", false) };
        if (/reasoning_effort|reasoning effort/i.test(message) && !this.noReasoning.has(model)) {
          this.noReasoning.add(model);
          return { kind: 'retry' };
        }
        // The model wrote something that is not JSON while JSON mode was on: hand the text to the repair step.
        const failed = (err.error as { failed_generation?: unknown } | undefined)?.failed_generation;
        if (/json_validate_failed|failed to generate json|failed_generation/i.test(message)) {
          if (typeof failed === 'string' && failed.trim()) return { kind: 'reply', text: failed };
          // The gateway threw the text away. Ask again without JSON mode; our own parser copes with loose output.
          if (!this.noJsonMode.has(model)) {
            this.noJsonMode.add(model);
            return { kind: 'retry' };
          }
          return { kind: 'reply', text: '' };
        }
        if (/response_format|json mode|json_object/i.test(message) && !this.noJsonMode.has(model)) {
          this.noJsonMode.add(model);
          return { kind: 'retry' };
        }
        return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', `The model gateway rejected the request: ${message.slice(0, 200)}`, false) };
      }
      if (status === 413) return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', "The request is larger than the key's rate limit allows", false) };
      if (status === 401 || status === 403) return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', 'The model gateway refused the key', false) };
      return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', `The model gateway returned an error (${status})`, status >= 500) };
    }
    return { kind: 'error', error: new LlmError('LLM_UNAVAILABLE', this.scrub((err as Error)?.message ?? 'Unknown model error'), true) };
  }

  async complete(request: LlmRequest): Promise<LlmReply> {
    const messages = toMessages(request);
    // Gateways admit a request against its prompt tokens plus the whole max_tokens, so pace on that.
    const need = Math.ceil(estimateTokens(messages.map((m) => m.content).join('\n')) * 1.15) + request.maxTokens;
    let rateRetries = 0;
    let waitedMs = 0;

    const tier = request.tier ?? 'strong';
    for (;;) {
      const picked = this.pick(need, tier, request.agent);
      if (!picked) throw new LlmError('LLM_BUDGET_EXCEEDED', "The key's budget or daily limit is used up", false);
      const { model, wait } = picked;
      if (wait > 0) {
        if (waitedMs + wait > MAX_WAIT_MS) throw new LlmError('LLM_RATE_LIMIT', 'The rate limit would hold this call for too long', true, wait);
        await sleep(wait, request.signal);
        waitedMs += wait;
      }
      this.limiter.reserve(model, need);
      const started = Date.now();
      try {
        const body: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
          model,
          messages,
          temperature: request.temperature ?? 0.2,
          max_tokens: request.maxTokens,
          ...(this.cfg.jsonMode && !this.noJsonMode.has(model) ? { response_format: { type: 'json_object' as const } } : {}),
          ...(this.cfg.reasoningEffort && !this.noReasoning.has(model) ? { reasoning_effort: this.cfg.reasoningEffort as OpenAI.ReasoningEffort } : {}),
        };
        const { data, response } = await this.client.chat.completions.create(body, { signal: request.signal }).withResponse();
        const usage = { prompt: data.usage?.prompt_tokens ?? 0, completion: data.usage?.completion_tokens ?? 0 };
        this.limiter.update(model, response.headers, need, usage.prompt + usage.completion);
        const choice = data.choices[0];
        const text = choice?.message?.content ?? '';
        if (!text.trim() && choice?.finish_reason === 'content_filter') {
          const blocked = this.filtered.get(request.agent) ?? new Set<string>();
          blocked.add(model);
          this.filtered.set(request.agent, blocked);
          const next = modelsAfterFilter(this.cfg, tier, blocked);
          console.warn(`[llm] the gateway's content filter blocked ${request.agent} on ${model}${next.length ? `; asking ${next[0]}` : ''}`);
          if (next.length) continue;
        }
        return { text, model: data.model ?? model, usage, latencyMs: Date.now() - started, waitedMs, finishReason: choice?.finish_reason ?? undefined };
      } catch (err) {
        this.limiter.release(model, need);
        if (request.signal?.aborted) throw new LlmError('LLM_UNAVAILABLE', 'The call was cancelled', false);
        const outcome = this.classify(err, model);
        if (outcome.kind === 'retry') continue;
        if (outcome.kind === 'reply') return { text: outcome.text, model, usage: { prompt: 0, completion: 0 }, latencyMs: Date.now() - started, waitedMs, finishReason: 'invalid_json' };
        // One model out of budget is not the whole key: set it aside and let pick() try the others.
        if (outcome.error.code === 'LLM_BUDGET_EXCEEDED' && outcome.error.retryAfterMs && modelsFor(this.cfg, tier).length > 1) {
          this.exhausted.set(model, Date.now() + Math.min(outcome.error.retryAfterMs, 6 * 3_600_000));
          continue;
        }
        if (outcome.error.code === 'LLM_RATE_LIMIT' && rateRetries < MAX_RATE_RETRIES) {
          rateRetries += 1;
          // Stay away from this model for as long as the gateway asked; pick() may find another free sooner.
          this.limiter.block(model, outcome.error.retryAfterMs ?? 8_000);
          continue;
        }
        throw outcome.error;
      }
    }
  }

  async ping(): Promise<{ ok: boolean; detail?: string }> {
    if (!this.cfg.baseUrl || !this.cfg.apiKey || !this.cfg.model) return { ok: false, detail: 'No model key is configured' };
    if (this.lastPing && Date.now() - this.lastPing.at < 60_000) return this.lastPing.result;
    let result: { ok: boolean; detail?: string };
    try {
      await this.client.models.list({ timeout: 8_000 });
      result = { ok: true };
    } catch (err) {
      const outcome = this.classify(err, this.model());
      result = { ok: false, detail: outcome.kind === 'error' ? outcome.error.message : 'The model gateway did not answer' };
    }
    this.lastPing = { at: Date.now(), result };
    return result;
  }
}
