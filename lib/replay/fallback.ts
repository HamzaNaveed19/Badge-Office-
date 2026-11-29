import type { StationId } from '../agents/protocol';
import { currentBadge, type RunState } from '../orchestrator/state';
import { CHAPTERS } from '../ui/plain';
import type { Signer } from './player';

/**
 * What happens when a live run on the demo company cannot start or stops part
 * way: the recording of the same job takes over, so the visitor still reaches
 * a finished result. This works out where the recording should take up, whose
 * signature it should carry, and what to tell the visitor.
 */

export interface TakeOver {
  /** The step the recording takes up from. Undefined: from the start. */
  fromStation?: StationId;
  /** The signature the visitor already gave in the live run, if it got that far. */
  presigned?: Signer;
  banner: { tone: 'warn'; text: string };
}

const sentence = (text: string) => (/[.!?]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`);

export function takeOverPlan(final: RunState): TakeOver {
  const reason = sentence(final.error?.message ?? final.endReason ?? 'A step did not complete');
  const from = final.station >= 2 ? (final.station as StationId) : undefined;
  const signature = currentBadge(final)?.signatures[0];
  return {
    ...(from ? { fromStation: from } : {}),
    ...(signature ? { presigned: { name: signature.name, ...(signature.title ? { title: signature.title } : {}) } } : {}),
    banner: {
      tone: 'warn',
      text: from
        ? `The live run stopped at step ${from}, ${CHAPTERS[from].title.toLowerCase()}: ${reason} What you see now is a recording of the same job, taken up from that step.`
        : `A live run could not start: ${reason} What you see now is a recording of the same job.`,
    },
  };
}
