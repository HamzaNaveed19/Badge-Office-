import { storedWorkspace, type Session, type StoredWorkspace } from '../agents/session';
import { parseWorkspaceFile } from '../workspace/schema';
import { getWorkspaceContent, getWorkspaceHead, logRunStart, runsToday } from './repo';
import { createDb, userOf, type Db, type SessionUser } from './server';

/**
 * The agent server's view of the signed-in user: which workspace they may run
 * on and how many runs they have started today. Built per request from the
 * session cookie; every query goes through row level security.
 */

/**
 * Parsed workspaces, kept for a while so the thirty-odd steps of a run do not
 * parse the same file thirty times. The key holds the content hash, so an
 * entry can never be stale: a changed workspace has a different key.
 */
const CACHE_SIZE = 24;
const cache = new Map<string, StoredWorkspace>();

function remember(key: string, value: StoredWorkspace): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > CACHE_SIZE) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

async function loadWorkspace(db: Db, userId: string, id: string): Promise<StoredWorkspace | undefined> {
  // A cheap read first: does it exist, is it this user's, and which content does it hold now?
  const head = await getWorkspaceHead(db, id);
  if (!head) return undefined;
  const key = `${userId}:${head.id}:${head.content_hash}`;
  const hit = cache.get(key);
  if (hit) {
    remember(key, hit);
    return hit.name === head.name && hit.confirmed === head.is_confirmed ? hit : { ...hit, name: head.name, confirmed: head.is_confirmed };
  }
  const parsed = parseWorkspaceFile(await getWorkspaceContent(db, id));
  if (!parsed.ok) return undefined;
  const stored: StoredWorkspace = { ...storedWorkspace(head.id, head.name, parsed.workspace, head.is_confirmed), hash: head.content_hash };
  remember(key, stored);
  return stored;
}

export function sessionFor(db: Db, user: SessionUser): Session {
  return {
    userId: user.id,
    workspace: (id) => loadWorkspace(db, user.id, id),
    runsToday: () => runsToday(db),
    logRunStart: (runId, workspaceId) => logRunStart(db, user.id, runId, workspaceId),
  };
}

/** The session of this request, or null when nobody is signed in or no database is configured. */
export async function sessionFromRequest(): Promise<Session | null> {
  const db = await createDb();
  if (!db) return null;
  const user = await userOf(db);
  return user ? sessionFor(db, user) : null;
}
