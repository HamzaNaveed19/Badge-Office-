import { createServerClient } from '@supabase/ssr';
import type { SupabaseClient } from '@supabase/supabase-js';
import { cookies } from 'next/headers';
import { cache } from 'react';
import { getConfig, hasDatabase } from '../config';
import { sessionCookieOptions } from './cookie-options';

/**
 * The database client (Supabase), server side only.
 *
 * The browser never talks to the database. Every request builds one client from
 * the signed-in user's session cookie, so the database's row level security
 * decides what that request may read and write. There is no service key in
 * this app.
 */

export type Db = SupabaseClient;

export interface SessionUser {
  id: string;
  email: string;
  fullName?: string;
}

/** A client for this request, or null when no database is configured. */
export async function createDb(): Promise<Db | null> {
  const config = getConfig();
  if (!hasDatabase(config)) return null;
  const store = await cookies();
  const options = sessionCookieOptions(config);
  return createServerClient(config.supabase.url!, config.supabase.publishableKey!, {
    cookieOptions: options,
    cookies: {
      getAll: () => store.getAll(),
      setAll(list) {
        try {
          for (const { name, value, options: o } of list) store.set(name, value, { ...o, ...options });
        } catch {
          // A Server Component cannot write cookies while it renders. The proxy refreshes the session for pages instead.
        }
      },
    },
  });
}

/** The verified user of a client, or null. The token is checked, never just decoded. */
export async function userOf(db: Db): Promise<SessionUser | null> {
  try {
    const { data, error } = await db.auth.getClaims();
    const claims = data?.claims;
    if (error || !claims || typeof claims.sub !== 'string' || claims.role !== 'authenticated') return null;
    const meta = (claims.user_metadata ?? {}) as { full_name?: unknown };
    return {
      id: claims.sub,
      email: typeof claims.email === 'string' ? claims.email : '',
      ...(typeof meta.full_name === 'string' && meta.full_name.trim() ? { fullName: meta.full_name.trim() } : {}),
    };
  } catch {
    return null;
  }
}

/** The signed-in user, for Server Components. Asked once per request. */
export const getSessionUser = cache(async (): Promise<SessionUser | null> => {
  const db = await createDb();
  return db ? userOf(db) : null;
});

/** True when sign-in is possible at all on this deployment. */
export function databaseConfigured(): boolean {
  return hasDatabase(getConfig());
}
