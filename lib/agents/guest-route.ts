import type { AppConfig } from '../config';
import { guestPassCookie, readGuestPass, type GuestMeter } from '../guard/guest-pass';
import { MADE_UP_MISSING, checkWorkspaceFile } from '../workspace/check';
import { OWN_WORKSPACE_ID, guestSession } from './demo';
import type { AgentResponse, ApiError, StartOutput } from './protocol';
import type { BadgeOfficeServer, HttpResult } from './server';
import { storedWorkspace, type StoredWorkspace } from './session';

/**
 * Starting a run and taking a step for a visitor. Kept apart from the route
 * files so it can be tested without a web server: the routes only read the
 * request and write the response.
 *
 * A visitor's own company file travels in the `workspace` field of the start
 * request and of every step. It is checked each time, and the run's tickets
 * are tied to its fingerprint at the start, so a step with a different file is
 * refused. Nothing of it is stored.
 */

export interface GuestRequest {
  /** The request's Cookie header. */
  cookie: string | null;
  address?: string;
  /** True when the app is served over https, so the cookie can be marked Secure. */
  secure: boolean;
  now: number;
}

export type GuestStartResult = HttpResult<{ ok: true; output: StartOutput } | { ok: false; error: ApiError }> & {
  /** Set-Cookie value to send back, present only when a run was started. */
  setCookie?: string;
};

export const GUEST_DAY_FULL =
  'Today’s live runs are used up. The recorded run is still there to watch, and live runs open again tomorrow.';

/** Split a request into the company file it carries, if any, and the rest the agent server reads. */
function carried(body: unknown): { rest: unknown; file?: unknown; madeUp: boolean } {
  if (!body || typeof body !== 'object' || Array.isArray(body) || !('workspace' in body || 'madeUp' in body)) return { rest: body, madeUp: false };
  const { workspace, madeUp, ...rest } = body as Record<string, unknown>;
  return { rest, ...(workspace === undefined ? {} : { file: workspace }), madeUp: madeUp === true };
}

function ownWorkspace(file: unknown): { ok: true; stored: StoredWorkspace } | { ok: false; error: ApiError } {
  const checked = checkWorkspaceFile(file);
  if (!checked.ok) return { ok: false, error: { code: 'INPUT_REJECTED', message: `The company file was not accepted: ${checked.errors.slice(0, 3).join(' ')}`, retryable: false } };
  return { ok: true, stored: storedWorkspace(OWN_WORKSPACE_ID, checked.workspace.catalog.company.name, checked.workspace) };
}

export async function guestStart(server: BadgeOfficeServer, config: AppConfig, meter: GuestMeter, body: unknown, request: GuestRequest): Promise<GuestStartResult> {
  if ((await meter.count(request.now)) >= config.guest.runsPerDay) {
    return { status: 429, body: { ok: false, error: { code: 'DAILY_LIMIT', message: GUEST_DAY_FULL, retryable: true } } };
  }
  const { rest, file, madeUp } = carried(body);
  let own: StoredWorkspace | undefined;
  if (file !== undefined) {
    if (!madeUp) return { status: 400, body: { ok: false, error: { code: 'INPUT_REJECTED', message: MADE_UP_MISSING, retryable: false } } };
    const checked = ownWorkspace(file);
    if (!checked.ok) return { status: 400, body: { ok: false, error: checked.error } };
    own = checked.stored;
  }
  const pass = readGuestPass(request.cookie, config.ticketSecret, request.now);
  let started = false;
  const session = guestSession({
    used: pass.runs,
    limit: config.guest.runsPerBrowserPerDay,
    own,
    onStart: async () => {
      started = true;
      await meter.add(request.now);
    },
  });
  const result = await server.start(rest, { session, address: request.address });
  if (!started) return result;
  return { ...result, setCookie: guestPassCookie({ day: pass.day, runs: pass.runs + 1 }, config.ticketSecret, request.secure) };
}

export async function guestStep(server: BadgeOfficeServer, route: string, body: unknown, signal?: AbortSignal): Promise<HttpResult<AgentResponse<unknown>>> {
  const { rest, file } = carried(body);
  let own: StoredWorkspace | undefined;
  if (file !== undefined) {
    const checked = ownWorkspace(file);
    if (!checked.ok) return { status: 400, body: { ok: false, ledgerEntries: [], ticket: '', error: checked.error } };
    own = checked.stored;
  }
  return server.agent(route, rest, { session: guestSession({ own }), signal });
}
