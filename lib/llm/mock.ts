import { estimateTokens, LlmError, type LlmProvider, type LlmReply, type LlmRequest } from './provider';

/**
 * Mock provider for tests and development. It plays replies from a handler or
 * from a recording of a real run, so the pipeline runs with no model at all.
 */

export type MockReply = string | LlmError;
export type MockHandler = (request: LlmRequest, nthCallOfAgent: number) => MockReply | Promise<MockReply>;

/** Replies of one recorded run, in call order per agent. */
export type ReplyRecording = Record<string, string[]>;

export class MockProvider implements LlmProvider {
  readonly name = 'mock';
  readonly calls: LlmRequest[] = [];
  private perAgent = new Map<string, number>();

  constructor(private handler: MockHandler, private modelName = 'mock-model') {}

  /** Play a recording. When an agent's replies run out it answers with nothing, which sends the step to its code fallback. */
  static fromRecording(recording: ReplyRecording, modelName = 'recorded-model'): MockProvider {
    return new MockProvider((request, n) => recording[request.agent]?.[n] ?? '', modelName);
  }

  /**
   * Play a recording again and again: the per-agent position resets whenever a new run starts
   * (the Recruiter's first call). Lets a development server run "live" with no model at all.
   */
  static replaying(recording: ReplyRecording, modelName = 'recorded-model'): MockProvider {
    let position = new Map<string, number>();
    return new MockProvider((request) => {
      if (request.agent === 'recruiter' && !request.repair && request.user.includes('<systems>')) position = new Map();
      const n = position.get(request.agent) ?? 0;
      position.set(request.agent, n + 1);
      return recording[request.agent]?.[n] ?? '';
    }, modelName);
  }

  /** Every reply is empty, so every agent falls back to code. Useful to run the whole pipeline with no model. */
  static silent(): MockProvider {
    return new MockProvider(() => '');
  }

  model(): string {
    return this.modelName;
  }

  async complete(request: LlmRequest): Promise<LlmReply> {
    if (request.signal?.aborted) throw new LlmError('LLM_UNAVAILABLE', 'The call was cancelled', false);
    const n = this.perAgent.get(request.agent) ?? 0;
    this.perAgent.set(request.agent, n + 1);
    this.calls.push(request);
    const reply = await this.handler(request, n);
    if (reply instanceof LlmError) throw reply;
    return {
      text: reply,
      model: this.modelName,
      usage: { prompt: estimateTokens(request.system + request.user), completion: estimateTokens(reply) },
      latencyMs: 1,
      waitedMs: 0,
      finishReason: 'stop',
    };
  }

  async ping(): Promise<{ ok: boolean }> {
    return { ok: true };
  }
}

/** Wraps a provider and keeps every reply, so a live run can be replayed in tests. */
export class RecordingProvider implements LlmProvider {
  readonly name: string;
  readonly recording: ReplyRecording = {};

  constructor(private inner: LlmProvider) {
    this.name = inner.name;
  }

  model(): string {
    return this.inner.model();
  }

  async complete(request: LlmRequest): Promise<LlmReply> {
    const reply = await this.inner.complete(request);
    (this.recording[request.agent] ??= []).push(reply.text);
    return reply;
  }

  ping() {
    return this.inner.ping();
  }
}
