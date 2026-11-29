/**
 * Per-address rate limit on live runs (FR-1002). Kept in memory: exact on one
 * server, best effort across serverless instances. A shared store would make
 * it global (the optional store of SRS section 7).
 */

const HOUR = 3_600_000;

export class RunRateLimiter {
  private hits = new Map<string, number[]>();

  constructor(private perHour: number, private now: () => number = Date.now) {}

  /** Record a run for this address, or refuse it when the hour's allowance is used. */
  take(address: string): { ok: true; remaining: number } | { ok: false; retryInMs: number } {
    const t = this.now();
    const recent = (this.hits.get(address) ?? []).filter((at) => t - at < HOUR);
    if (recent.length >= this.perHour) {
      this.hits.set(address, recent);
      return { ok: false, retryInMs: HOUR - (t - recent[0]) };
    }
    recent.push(t);
    this.hits.set(address, recent);
    if (this.hits.size > 5000) this.prune(t);
    return { ok: true, remaining: this.perHour - recent.length };
  }

  private prune(t: number): void {
    for (const [key, list] of this.hits) if (list.every((at) => t - at >= HOUR)) this.hits.delete(key);
  }
}
