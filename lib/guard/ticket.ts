import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/**
 * Run ticket (FR-1001). A signed token every run must carry. It caps the
 * model calls of the run, expires after 30 minutes, and ties the run to one
 * account and one workspace as it was at the start. The server is stateless,
 * so the counter travels inside the ticket and is re-signed on every response.
 */

export interface TicketPayload {
  runId: string;
  /** Model calls made so far. */
  calls: number;
  max: number;
  /** Expiry, epoch milliseconds. */
  exp: number;
  /** job: a prepared job of the workspace. custom: a job the user typed. setup: the Catalog Builder, outside any run. */
  kind: 'job' | 'custom' | 'setup';
  /** Tickets of one run are split into lanes so parallel calls keep exact counts. */
  lane?: string;
  /** The account the run belongs to. */
  uid?: string;
  /** The workspace the run works on, and the fingerprint of its content at the start. */
  ws?: string;
  wsh?: string;
}

export const TICKET_TTL_MS = 30 * 60_000;

const b64 = (s: string) => Buffer.from(s, 'utf8').toString('base64url');
const sign = (body: string, secret: string) => createHmac('sha256', secret).update(body).digest('base64url');

export function newRunId(): string {
  return `run_${randomBytes(8).toString('hex')}`;
}

export function issueTicket(payload: TicketPayload, secret: string): string {
  const body = b64(JSON.stringify(payload));
  return `${body}.${sign(body, secret)}`;
}

export type TicketCheck = { ok: true; payload: TicketPayload } | { ok: false; code: 'TICKET_INVALID' | 'TICKET_EXHAUSTED'; message: string };

export function verifyTicket(ticket: unknown, secret: string, now: number, runId?: string): TicketCheck {
  if (typeof ticket !== 'string' || !ticket.includes('.')) return { ok: false, code: 'TICKET_INVALID', message: 'This run has no valid ticket. Start a new run.' };
  const [body, mac] = ticket.split('.');
  const expected = sign(body, secret);
  const a = Buffer.from(mac ?? '');
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return { ok: false, code: 'TICKET_INVALID', message: 'This run ticket was changed or is not ours. Start a new run.' };
  let payload: TicketPayload;
  try {
    payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as TicketPayload;
  } catch {
    return { ok: false, code: 'TICKET_INVALID', message: 'This run ticket cannot be read. Start a new run.' };
  }
  if (typeof payload.exp !== 'number' || now > payload.exp) return { ok: false, code: 'TICKET_INVALID', message: 'This run ticket has expired. Start a new run.' };
  if (runId !== undefined && payload.runId !== runId) return { ok: false, code: 'TICKET_INVALID', message: 'This ticket belongs to a different run.' };
  return { ok: true, payload };
}

/** Counts model calls against the ticket's cap during one request. */
export class CallBudget {
  private used: number;
  constructor(private payload: TicketPayload) {
    this.used = payload.calls;
  }
  get remaining(): number {
    return Math.max(0, this.payload.max - this.used);
  }
  canCall(): boolean {
    return this.used < this.payload.max;
  }
  spend(): void {
    this.used += 1;
  }
  get spentHere(): number {
    return this.used - this.payload.calls;
  }
  /** The ticket to hand back, with the counter increased. */
  reissue(secret: string): string {
    return issueTicket({ ...this.payload, calls: this.used }, secret);
  }
}
