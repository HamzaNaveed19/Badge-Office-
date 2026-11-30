import type { StationId } from '../agents/protocol';
import type { Signature } from '../badge/schema';
import { signatureEntry } from '../orchestrator/signature';
import type { RunEvent } from '../orchestrator/state';
import type { Recording } from './recording';

/**
 * Plays a recording: the recorded events, in order, at a pace a person can
 * follow. Three things are not replayed as they were:
 *
 * 1. The pace. A real run takes one to two minutes, most of it waiting for the
 *    model. The waits are shortened so the whole run takes about a minute.
 * 2. The signature. The run stops at sign-off and waits for the person
 *    watching. Their name goes on the badge, not the recorded one, and the
 *    badge is issued now, not on the day of the recording.
 * 3. Everything after the signature is dated from the moment they signed.
 *
 * The ledger's hash chain and the badge's hash are computed by the reducer as
 * the events arrive, so both are valid for the name the visitor typed.
 */

/** About how long a recording takes to play, not counting the wait for the signature. */
export const TARGET_MS = 52_000;
/** The longest pause between two events. */
export const MAX_GAP_MS = 2_400;
/** A short hold before each new station, so a change of step is seen. */
export const STATION_HOLD_MS = 1_200;
/** How long a held action stays on screen before the recorded decision arrives. */
export const REVIEW_HOLD_MS = 4_500;

export type PlayResult = 'finished' | 'on_hold' | 'aborted';

export interface Signer {
  name: string;
  title?: string;
}

export interface PlayOptions {
  emit: (event: RunEvent) => void;
  /** Asked once, at sign-off. Resolve with null when the person does not sign: the run then stays on hold. */
  signoff: (info: { statement: string }, signal?: AbortSignal) => Promise<Signer | null>;
  /** Awaited before each event that is played at pace. Used for pause and for going one step at a time. */
  gate?: (event: RunEvent, index: number) => Promise<void>;
  signal?: AbortSignal;
  /** Start here: everything before the first event of this station arrives at once. */
  fromStation?: StationId;
  /** A signature the person already gave, used without asking when sign-off lies before `fromStation`. */
  presigned?: Signer;
  targetMs?: number;
  now?: () => number;
  /** Waits; resolves early when the signal aborts. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

const defaultSleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    if (ms <= 0 || signal?.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });

/**
 * The wait before each event, in milliseconds. Recorded gaps are scaled down
 * by one factor and capped, so quick stretches stay quick and long waits for
 * the model become short pauses.
 */
export function schedule(recording: Recording, targetMs = TARGET_MS): number[] {
  const { events } = recording;
  const firstStation = events.findIndex((x) => x.e.type === 'station');
  const hold = (i: number) => (events[i].e.type === 'station' && i > firstStation ? STATION_HOLD_MS : 0);
  const fixed = (i: number) => events[i].e.type === 'review_decided';
  const gap = (i: number) => (i === 0 ? 0 : Math.max(0, events[i].t - events[i - 1].t));

  let reserved = 0;
  for (let i = 0; i < events.length; i++) reserved += fixed(i) ? REVIEW_HOLD_MS : hold(i);
  const budget = Math.max(0, targetMs - reserved);

  const total = (scale: number) => {
    let sum = 0;
    for (let i = 0; i < events.length; i++) if (!fixed(i)) sum += Math.min(gap(i) * scale, MAX_GAP_MS);
    return sum;
  };
  // The largest factor, at most 1, whose capped gaps fit the budget.
  let lo = 0;
  let hi = 1;
  if (total(1) > budget) {
    for (let n = 0; n < 40; n++) {
      const mid = (lo + hi) / 2;
      if (total(mid) > budget) hi = mid;
      else lo = mid;
    }
  } else lo = 1;

  return events.map((_, i) => (fixed(i) ? REVIEW_HOLD_MS : Math.round(Math.min(gap(i) * lo, MAX_GAP_MS) + hold(i))));
}

/** How long a recording plays for, not counting the wait for the signature. */
export function playLength(recording: Recording, targetMs = TARGET_MS): number {
  return schedule(recording, targetMs).reduce((a, b) => a + b, 0);
}

const shiftIso = (iso: string, by: number): string => {
  const at = Date.parse(iso);
  return Number.isNaN(at) ? iso : new Date(at + by).toISOString();
};

/** Every string inside a value, with one name swapped for another. */
function renamed<T>(value: T, from: string, to: string): T {
  if (!from || from === to) return value;
  const json = (s: string) => JSON.stringify(s).slice(1, -1);
  return JSON.parse(JSON.stringify(value).split(json(from)).join(json(to))) as T;
}

/**
 * An event from after the signature, moved to the visitor's time and carrying the visitor's signature.
 * Later steps quote the log, so the recorded signer's name is replaced in them too.
 */
function afterSignature(event: RunEvent, signature: Signature, by: number, recordedName: string): RunEvent {
  switch (event.type) {
    case 'ledger':
      if (event.tag === 'signature') return { type: 'ledger', drafts: [signatureEntry(signature)], tag: 'signature' };
      return { ...event, drafts: event.drafts.map((d) => ({ ...renamed(d, recordedName, signature.name), ts: shiftIso(d.ts, by) })) };
    case 'verdict':
    case 'finished':
      return { ...event, at: shiftIso(event.at, by) };
    default:
      return event;
  }
}

export async function play(recording: Recording, opts: PlayOptions): Promise<PlayResult> {
  const { events } = recording;
  const { signal } = opts;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? defaultSleep;
  const delays = schedule(recording, opts.targetMs);
  const jump = opts.fromStation ? events.findIndex((x) => x.e.type === 'station' && x.e.station === opts.fromStation) : -1;
  /** Events before this index arrive at once. */
  const paced = Math.max(0, jump);

  let signature: Signature | undefined;
  let recordedName = '';
  let moved = 0;

  for (let i = 0; i < events.length; i++) {
    if (signal?.aborted) return 'aborted';
    const event = events[i].e;
    const atPace = i >= paced;

    if (atPace) {
      await sleep(delays[i], signal);
      if (signal?.aborted) return 'aborted';
      if (opts.gate) {
        await opts.gate(event, i);
        if (signal?.aborted) return 'aborted';
      }
    }

    if (event.type === 'signed') {
      const typed = !atPace && opts.presigned ? opts.presigned : await opts.signoff({ statement: event.signature.statement ?? '' }, signal);
      if (signal?.aborted) return 'aborted';
      const name = typed?.name.trim();
      if (!name) return 'on_hold';
      const at = now();
      const recordedAt = Date.parse(event.signature.signedAt);
      moved = Number.isNaN(recordedAt) ? 0 : at - recordedAt;
      recordedName = event.signature.name;
      signature = { ...event.signature, name, title: typed?.title?.trim() || event.signature.title, signedAt: new Date(at).toISOString() };
      opts.emit({ type: 'signed', signature });
      continue;
    }

    opts.emit(signature ? afterSignature(event, signature, moved, recordedName) : event);
  }
  return 'finished';
}
