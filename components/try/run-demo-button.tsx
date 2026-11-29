'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { DEMO_WORKSPACE_ID } from '@/lib/agents/protocol';
import { TRY_RUN_URL, queueDemoJob } from '@/lib/client/storage';
import { hasRecording } from '@/lib/replay/recording';
import { useHealth } from '../site/status-pill';
import { Button, linkButton } from '../ui';

/**
 * One click to a live run of a demo job, with no account. The run starts from
 * this click, never from an address, so a shared or crawled link cannot spend
 * model calls. When live runs are not available right now, the same button
 * leads to the recording of the job and says so.
 */
export function RunDemoButton({ jobId = 'refund-agent', label = 'Run it live, no account', big = true }: { jobId?: string; label?: string; big?: boolean }) {
  const router = useRouter();
  const { health } = useHealth();
  // While health is still loading the button offers the live run: a refusal then falls back to the recording by itself.
  const unavailable = !!health && health.status !== 'live';

  if (unavailable && hasRecording(jobId)) {
    return (
      <Link href={`/try?watch=${jobId}`} className={linkButton(true, big)} title={health.detail ?? 'Live runs are not available right now.'}>
        Watch the recorded run →
      </Link>
    );
  }
  return (
    <Button
      variant="primary"
      size={big ? 'lg' : 'md'}
      onClick={() => {
        queueDemoJob(DEMO_WORKSPACE_ID, jobId);
        router.push(TRY_RUN_URL);
      }}
    >
      {label} →
    </Button>
  );
}

/** One line under the buttons that says, truthfully, what the visitor is about to get. */
export function LiveNote() {
  const { health } = useHealth();
  if (health && health.status !== 'live') {
    return <>Live runs are not available right now ({health.status === 'live_off' ? 'they are switched off on this deployment' : 'the AI model cannot be reached'}), so the button plays a recording of a real run instead.</>;
  }
  return <>A live run takes two to four minutes and asks you for two things: one decision and your name.</>;
}
