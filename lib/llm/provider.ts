/**
 * Provider interface (SRS section 7, rule 6). Every model call goes through
 * it, so the LiteLLM implementation can be swapped for a mock that plays
 * recorded replies.
 */

/**
 * How much model a step needs. `strong` is for steps that reason, plan or use
 * tools; `fast` is for short, well-bounded steps, which a smaller and cheaper
 * model does as well. A deployment with one model serves both with it.
 */
export type ModelTier = 'strong' | 'fast';

export interface LlmRequest {
  /** Agent making the call; the mock keys its replies on it. */
  agent: string;
  /** Which of the deployment's models to ask first. Defaults to strong. */
  tier?: ModelTier;
  system: string;
  user: string;
  maxTokens: number;
  temperature?: number;
  /** Set on the single repair attempt: the invalid reply and what was wrong with it. */
  repair?: { reply: string; errors: string };
  signal?: AbortSignal;
}

export interface LlmReply {
  text: string;
  model: string;
  usage: { prompt: number; completion: number };
  latencyMs: number;
  /** Time spent waiting for the rate limit before the call was sent. */
  waitedMs: number;
  finishReason?: string;
}

export interface LlmProvider {
  readonly name: string;
  complete(request: LlmRequest): Promise<LlmReply>;
  /** Cheap reachability check for the health endpoint. */
  ping(): Promise<{ ok: boolean; detail?: string }>;
  /** Model the provider will use by default, for display. */
  model(): string;
}

export type LlmErrorCode = 'LLM_TIMEOUT' | 'LLM_UNAVAILABLE' | 'LLM_RATE_LIMIT' | 'LLM_BUDGET_EXCEEDED';

export class LlmError extends Error {
  constructor(
    public code: LlmErrorCode,
    message: string,
    public retryable: boolean,
    public retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export const REPAIR_INSTRUCTION = (errors: string) =>
  `Your reply could not be used.\nProblems:\n${errors}\nReply again with ONE JSON object that matches the required format exactly. No other text, no code fences.`;

export function toMessages(request: LlmRequest): { role: 'system' | 'user' | 'assistant'; content: string }[] {
  const messages: { role: 'system' | 'user' | 'assistant'; content: string }[] = [
    { role: 'system', content: request.system },
    { role: 'user', content: request.user },
  ];
  if (request.repair) {
    messages.push({ role: 'assistant', content: request.repair.reply.slice(0, 2500) || '(empty reply)' });
    messages.push({ role: 'user', content: REPAIR_INSTRUCTION(request.repair.errors) });
  }
  return messages;
}

/** Rough token estimate: enough to pace calls against a tokens-per-minute limit. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.6);
}
