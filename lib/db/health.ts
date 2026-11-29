import { getConfig, hasDatabase } from '../config';
import { createDb, userOf } from './server';

/**
 * Whether the database answers, for the health route and the status pill.
 * The answer is kept for a few seconds so a page that polls health does not
 * turn into a stream of requests to the sign-in service.
 */

export type DatabaseHealth = 'ok' | 'unreachable' | 'not_configured';

const TTL_MS = 15_000;
const TIMEOUT_MS = 3_000;
let last: { at: number; value: Exclude<DatabaseHealth, 'not_configured'> } | undefined;

export async function databaseHealth(now = Date.now()): Promise<DatabaseHealth> {
  const config = getConfig();
  if (!hasDatabase(config)) return 'not_configured';
  if (last && now - last.at < TTL_MS) return last.value;
  let value: 'ok' | 'unreachable' = 'unreachable';
  try {
    // The sign-in service's own health endpoint: it answers without a session.
    const res = await fetch(`${config.supabase.url}/auth/v1/health`, { headers: { apikey: config.supabase.publishableKey! }, cache: 'no-store', signal: AbortSignal.timeout(TIMEOUT_MS) });
    value = res.ok ? 'ok' : 'unreachable';
  } catch {
    value = 'unreachable';
  }
  last = { at: now, value };
  return value;
}

export async function signedIn(): Promise<boolean> {
  try {
    const db = await createDb();
    return db ? !!(await userOf(db)) : false;
  } catch {
    return false;
  }
}
