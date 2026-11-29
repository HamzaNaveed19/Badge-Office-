/**
 * Record one live run of a job of the demo company, for the public page at /try.
 *
 *   npm run record-run -- --job refund-agent
 *
 * It runs the job through the configured model, exactly as a visitor's live run does, and writes
 * public/recordings/<job>.json: the run's events with the time each one arrived. /try plays that
 * file back, labelled with the date and the model. Only a run that ends with a signed, issued
 * badge is kept; anything else leaves the existing recording untouched.
 *
 *   add --replies to also save the model's replies to fixtures/llm/<job>.json for the golden tests
 *   add --deny to decline the held action, --quiet for the summary only
 *   add --out path.json to write somewhere else
 *
 * After recording, run "npm test". The tests in tests/golden pin each recording's verdict and
 * number of badge versions; if the new run ended differently, update those expectations by hand
 * once you have looked at the run and are satisfied it is a fair one to show.
 *
 * A run that is not live (--replay file.json, or --mock) can only be written with --out, so a
 * replay can never silently take the place of a real recording.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEMO_WORKSPACE_ID } from '@/lib/agents/protocol';
import { currentBadge } from '@/lib/orchestrator/state';
import { playLength } from '@/lib/replay/player';
import { createRecorder } from '@/lib/replay/recorder';
import { asRecording, hasRecording } from '@/lib/replay/recording';
import { arg, flag } from './_env';
import { headlessRun, summary } from './headless-run';

async function main(): Promise<number> {
  const jobId = arg('job');
  if (!jobId || jobId === 'true') {
    console.error('Say which job to record: npm run record-run -- --job refund-agent');
    return 1;
  }
  const replayFile = arg('replay');
  const mock = flag('mock');
  const live = !replayFile && !mock;
  const out = arg('out') ?? (live ? `public/recordings/${jobId}.json` : undefined);
  if (!out || out === 'true') {
    console.error('This run is not live, so it cannot replace a real recording. Add --out path.json to write it somewhere else.');
    return 1;
  }

  const recorder = createRecorder();
  const { state, ms } = await headlessRun({
    jobId,
    workspaceId: DEMO_WORKSPACE_ID,
    replayFile,
    mock,
    record: flag('replies'),
    deny: flag('deny'),
    quiet: flag('quiet'),
    signer: 'Recorded Signer',
    reviewer: 'Recorded Reviewer',
    onEvent: recorder.emit,
  });
  console.log(`\n----- summary -----\n${summary(state, ms)}`);

  const badge = currentBadge(state);
  if (state.phase !== 'done' || !badge || badge.signatures.length === 0 || !state.verdict) {
    console.error('\nNot kept: the run did not end with a signed badge and a verdict.');
    return 1;
  }
  if (state.usage.degradedSteps > 0 && !flag('allow-fallbacks')) {
    console.error(`\nNot kept: ${state.usage.degradedSteps} step(s) fell back to code because the model's reply could not be used. A recording should show the model at work. Run it again, or add --allow-fallbacks to keep it anyway.`);
    for (const e of state.ledger.filter((x) => x.degraded)) {
      const why = (e.output?.full ?? '').replace(/^The model output could not be used:\n/, '').replace(/\n\nCode produced this step instead\.$/, '');
      console.error(`  - ${e.actor.name}${e.station ? `, step ${e.station}` : ''}${e.round ? `, round ${e.round}` : ''}: ${why.replace(/\s+/g, ' ').slice(0, 300)}`);
    }
    // The whole ledger, with every model reply, so the cause can be read. tmp/ is not committed.
    const rejected = `tmp/rejected-runs/${jobId}-${Date.now()}.json`;
    mkdirSync(dirname(rejected), { recursive: true });
    writeFileSync(rejected, JSON.stringify({ jobId, model: state.ledger.find((x) => x.model)?.model, ledger: state.ledger }, null, 1));
    console.error(`  The run's ledger is in ${rejected}.`);
    return 1;
  }

  const recording = recorder.finish({ jobId, jobName: state.jobName ?? jobId });
  if (!asRecording(JSON.parse(JSON.stringify(recording)))) {
    console.error('\nNot kept: what was recorded does not have the shape of a recording.');
    return 1;
  }
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, JSON.stringify(recording));
  console.log(`\nSaved ${out}: ${recording.events.length} events, model ${recording.model}, ${Math.round(recording.durationMs / 1000)}s as run, about ${Math.round(playLength(recording) / 1000)}s to play.`);
  if (live && !hasRecording(jobId)) console.log(`Note: add "${jobId}" to RECORDED_JOBS in lib/replay/recording.ts so the page offers this recording.`);
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
