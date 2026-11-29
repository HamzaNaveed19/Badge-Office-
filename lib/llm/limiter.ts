/**
 * Pacing against a tokens-per-minute limit. The gateway reports its limit and
 * what is left in response headers; this keeps a token bucket per model so a
 * call waits its turn instead of failing with a 429. State lives in memory:
 * best effort on a stateless host, exact on a single local server.
 */

interface Bucket {
  limit: number;
  remaining: number;
  updatedAt: number;
}

export class TokenLimiter {
  private buckets = new Map<string, Bucket>();
  private inflight = new Map<string, number>();
  /** After a 429 the gateway says how long to stay away from a model. */
  private blockedUntil = new Map<string, number>();

  constructor(private now: () => number = Date.now) {}

  private level(model: string): Bucket | undefined {
    const b = this.buckets.get(model);
    if (!b) return undefined;
    const t = this.now();
    const refilled = Math.min(b.limit, b.remaining + ((t - b.updatedAt) / 60_000) * b.limit);
    return { limit: b.limit, remaining: refilled, updatedAt: t };
  }

  /** Milliseconds until `need` tokens are available for this model. Zero when the limit is unknown. */
  waitFor(model: string, need: number): number {
    const blocked = Math.max(0, (this.blockedUntil.get(model) ?? 0) - this.now());
    const b = this.level(model);
    if (!b) return blocked;
    const wanted = Math.min(need, b.limit * 0.98);
    if (b.remaining >= wanted) return blocked;
    return Math.max(blocked, Math.ceil(((wanted - b.remaining) / b.limit) * 60_000));
  }

  /** Set tokens aside before a call so two parallel calls do not spend the same budget. */
  reserve(model: string, need: number): void {
    const b = this.level(model);
    if (b) this.buckets.set(model, { ...b, remaining: Math.max(0, b.remaining - need) });
    this.inflight.set(model, (this.inflight.get(model) ?? 0) + need);
  }

  /** After a reply: take the gateway's own count as the truth, less what other calls in flight have set aside. */
  update(model: string, headers: Headers | undefined, reserved: number, used: number): void {
    const pending = Math.max(0, (this.inflight.get(model) ?? 0) - reserved);
    this.inflight.set(model, pending);
    const limit = Number(headers?.get('x-ratelimit-limit-tokens'));
    const left = headers?.get('x-ratelimit-remaining-tokens');
    if (Number.isFinite(limit) && limit > 0 && left !== null && left !== undefined && Number.isFinite(Number(left))) {
      this.buckets.set(model, { limit, remaining: Math.max(0, Number(left) - pending), updatedAt: this.now() });
      return;
    }
    const b = this.level(model);
    if (b) this.buckets.set(model, { ...b, remaining: Math.max(0, Math.min(b.limit, b.remaining + reserved - used)) });
  }

  /** A call failed before spending anything: give its reservation back. */
  release(model: string, reserved: number): void {
    this.inflight.set(model, Math.max(0, (this.inflight.get(model) ?? 0) - reserved));
    const b = this.level(model);
    if (b) this.buckets.set(model, { ...b, remaining: Math.min(b.limit, b.remaining + reserved) });
  }

  /** After a 429: stay away from this model for as long as the gateway asked. */
  block(model: string, retryAfterMs: number): void {
    this.blockedUntil.set(model, this.now() + retryAfterMs + 300);
  }

  snapshot(): Record<string, { limit: number; remaining: number }> {
    const out: Record<string, { limit: number; remaining: number }> = {};
    for (const model of this.buckets.keys()) {
      const b = this.level(model)!;
      out[model] = { limit: b.limit, remaining: Math.round(b.remaining) };
    }
    return out;
  }
}

/** Parse a retry hint from a header value or an error message such as "try again in 7.3s". */
export function parseRetryAfter(header: string | null | undefined, message = ''): number | undefined {
  const fromHeader = Number(header);
  if (header && Number.isFinite(fromHeader)) return Math.ceil(fromHeader * 1000);
  const m = /try again in\s+(?:(\d+)h)?\s*(?:(\d+)m(?!s))?\s*(?:([\d.]+)s)?\s*(?:([\d.]+)ms)?/i.exec(message);
  if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return undefined;
  return Math.ceil((Number(m[1] ?? 0) * 3600 + Number(m[2] ?? 0) * 60 + Number(m[3] ?? 0)) * 1000 + Number(m[4] ?? 0));
}

export const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new Error('aborted'));
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(timer);
      reject(new Error('aborted'));
    }, { once: true });
  });
