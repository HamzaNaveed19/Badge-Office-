import type { RunEvent } from '../orchestrator/state';
import { RECORDING_VERSION, type Recording } from './recording';

/**
 * Records a run by standing where the run's events pass: hand `emit` to the
 * state machine (or call it from your own emit), then call `finish`.
 */
export interface Recorder {
  emit: (event: RunEvent) => void;
  /** The recording so far. `model` defaults to the one the run reported when it started. */
  finish: (job: { jobId: string; jobName: string; model?: string }) => Recording;
}

export function createRecorder(now: () => number = Date.now): Recorder {
  const events: Recording['events'] = [];
  let startedAt: number | undefined;
  return {
    emit(event) {
      const at = now();
      startedAt ??= at;
      events.push({ t: at - startedAt, e: event });
    },
    finish(job) {
      const first = events[0]?.e;
      if (!first || first.type !== 'run_started') throw new Error('Nothing to record: the run did not start.');
      return {
        version: RECORDING_VERSION,
        jobId: job.jobId,
        jobName: job.jobName,
        recordedAt: first.at,
        model: job.model ?? first.model ?? 'unknown',
        durationMs: events[events.length - 1].t,
        events,
      };
    },
  };
}
