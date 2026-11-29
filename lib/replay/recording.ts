import type { RunEvent } from '../orchestrator/state';

/**
 * A recording: the events of one real run, with the time each one arrived.
 * Playing it feeds the same events through the same reducer as a live run
 * (lib/orchestrator/state), so a recording and a live run share every screen.
 *
 * A recording never claims to be live. It carries the date it was made and the
 * model that made it, and every screen that plays one shows both.
 */

export const RECORDING_VERSION = 2;

export interface Recording {
  version: typeof RECORDING_VERSION;
  /** The job of the demo company the run was for. */
  jobId: string;
  jobName: string;
  /** When the run was made, ISO time. */
  recordedAt: string;
  /** The model that answered in that run. */
  model: string;
  /** How long the real run took. */
  durationMs: number;
  /** `t` is milliseconds since the run started. */
  events: { t: number; e: RunEvent }[];
}

/** What a screen needs to label a recording honestly. */
export interface RecordedInfo {
  jobId: string;
  jobName: string;
  at: string;
  model: string;
  durationMs: number;
}

export function recordedInfo(recording: Recording): RecordedInfo {
  return { jobId: recording.jobId, jobName: recording.jobName, at: recording.recordedAt, model: recording.model, durationMs: recording.durationMs };
}

/** The jobs of the demo company that have a recording under public/recordings. */
export const RECORDED_JOBS = ['refund-agent', 'invoice-agent', 'release-agent'] as const;
export type RecordedJob = (typeof RECORDED_JOBS)[number];

export function hasRecording(jobId: string | null | undefined): jobId is RecordedJob {
  return !!jobId && (RECORDED_JOBS as readonly string[]).includes(jobId);
}

export function recordingUrl(jobId: RecordedJob): string {
  return `/recordings/${jobId}.json`;
}

/** Check that a parsed file has the shape of a recording. It does not judge the events: the reducer does that. */
export function asRecording(raw: unknown): Recording | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Partial<Recording>;
  if (r.version !== RECORDING_VERSION) return undefined;
  if (typeof r.jobId !== 'string' || typeof r.jobName !== 'string' || typeof r.recordedAt !== 'string' || typeof r.model !== 'string' || typeof r.durationMs !== 'number') return undefined;
  if (Number.isNaN(Date.parse(r.recordedAt))) return undefined;
  if (!Array.isArray(r.events) || r.events.length === 0) return undefined;
  const sound = r.events.every((x) => !!x && typeof x.t === 'number' && !!x.e && typeof x.e === 'object' && typeof (x.e as { type?: unknown }).type === 'string');
  if (!sound || r.events[0].e.type !== 'run_started') return undefined;
  return r as Recording;
}
