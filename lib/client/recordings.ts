import { asRecording, recordingUrl, type RecordedJob, type Recording } from '../replay/recording';

/** Recordings in the browser: fetched once from /recordings and kept for the life of the page. */

const loading = new Map<RecordedJob, Promise<Recording>>();

export function loadRecording(jobId: RecordedJob): Promise<Recording> {
  const known = loading.get(jobId);
  if (known) return known;
  const fresh = fetch(recordingUrl(jobId))
    .then((res) => {
      if (!res.ok) throw new Error(`The recording could not be loaded (${res.status}).`);
      return res.json() as Promise<unknown>;
    })
    .then((raw) => {
      const recording = asRecording(raw);
      if (!recording || recording.jobId !== jobId) throw new Error('The recording file is not in the expected format.');
      return recording;
    })
    .catch((err: unknown) => {
      // A failed load must not be remembered: the next try starts again.
      loading.delete(jobId);
      throw err;
    });
  loading.set(jobId, fresh);
  return fresh;
}
