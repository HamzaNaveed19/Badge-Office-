/**
 * A small in-memory limiter for sign-in, sign-up and password-reset attempts.
 * Exact on one server and best effort across serverless instances; the
 * sign-in service keeps its own limits behind it.
 */

export class Throttle {
  private hits = new Map<string, number[]>();

  constructor(private max: number, private windowMs: number, private now: () => number = Date.now) {}

  /** Count one attempt for this key. False when the key has used its allowance. */
  take(key: string): boolean {
    const t = this.now();
    const recent = (this.hits.get(key) ?? []).filter((at) => t - at < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(t);
    this.hits.set(key, recent);
    if (this.hits.size > 5000) for (const [k, list] of this.hits) if (list.every((at) => t - at >= this.windowMs)) this.hits.delete(k);
    return true;
  }
}

const holder = globalThis as unknown as { __badgeOfficeAuthThrottle?: Throttle };

/** Twenty attempts per address in ten minutes, across sign-in, sign-up and reset. */
export function authThrottle(): Throttle {
  return (holder.__badgeOfficeAuthThrottle ??= new Throttle(20, 10 * 60_000));
}
