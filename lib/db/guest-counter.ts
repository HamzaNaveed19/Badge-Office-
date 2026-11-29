import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type { AppConfig } from '../config';
import { hasDatabase } from '../config';
import { dayOf, memoryGuestMeter, type GuestMeter } from '../guard/guest-pass';

/**
 * The day's count of live runs by visitors with no account, kept in the
 * database so that every server instance sees the same number. See the
 * migration 20261129000000_guest_runs.sql: one row per day, reached only
 * through two functions.
 *
 * The demo must never depend on the database. So this meter is always paired
 * with one in memory: if the database is not configured, is unreachable, is
 * slow or has not had the migration applied, the count in memory answers
 * instead, and the run goes ahead. A cap that is briefly best-effort is better
 * than a demo that is down. The other protections do not depend on any of
 * this: the cap on model calls in every run ticket, the per-address limit and
 * the switch that turns live runs off.
 */

const TIMEOUT_MS = 2_500;

/** A meter backed by the database. Its calls throw when the database cannot answer. */
export function databaseGuestMeter(db: Pick<SupabaseClient, 'rpc'>): GuestMeter {
  const call = async (fn: 'guest_runs_on' | 'guest_run_started', now: number): Promise<number> => {
    const { data, error } = await db.rpc(fn, { p_day: dayOf(now) }).abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    if (error) throw new Error(`${fn}: ${error.message}`);
    if (typeof data !== 'number' || !Number.isFinite(data)) throw new Error(`${fn}: no number came back`);
    return data;
  };
  return {
    count: (now) => call('guest_runs_on', now),
    add: async (now) => {
      await call('guest_run_started', now);
    },
  };
}

/** After a failure the database is left alone for this long, so a database that is down does not slow every visitor. */
export const REST_AFTER_FAILURE_MS = 60_000;

/**
 * Use `primary` while it answers, and `spare` when it does not. Every run is
 * counted in both, so the spare is never far behind when it has to take over.
 * After a failure the primary is not asked again for a minute. `onTrouble` is
 * told once per kind of failure, for the server log.
 */
export function withSpare(primary: GuestMeter, spare: GuestMeter, onTrouble: (what: string) => void = () => undefined, clock: () => number = Date.now): GuestMeter {
  const told = new Set<string>();
  let restUntil = 0;
  const failed = (what: string) => {
    restUntil = clock() + REST_AFTER_FAILURE_MS;
    if (told.has(what)) return;
    told.add(what);
    onTrouble(what);
  };
  const resting = () => clock() < restUntil;
  return {
    async count(now) {
      const local = await spare.count(now);
      if (resting()) return local;
      try {
        // The larger of the two: the database knows about other instances, this one knows about a run just started here.
        return Math.max(local, await primary.count(now));
      } catch (err) {
        failed(`count: ${(err as Error)?.message ?? 'failed'}`);
        return local;
      }
    },
    async add(now) {
      await spare.add(now);
      if (resting()) return;
      try {
        await primary.add(now);
      } catch (err) {
        failed(`add: ${(err as Error)?.message ?? 'failed'}`);
      }
    },
  };
}

/** The meter this deployment uses: the database's when one is configured, with the count in memory as its spare. */
export function guestMeterFor(config: AppConfig): GuestMeter {
  const memory = memoryGuestMeter();
  if (!hasDatabase(config)) return memory;
  // No session and no cookies: this client only ever calls the two counting functions, as the anonymous role.
  const db = createClient(config.supabase.url!, config.supabase.publishableKey!, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } });
  return withSpare(databaseGuestMeter(db), memory, (what) => console.warn(`[guest meter] the database count is not available, counting in memory instead (${what})`));
}
