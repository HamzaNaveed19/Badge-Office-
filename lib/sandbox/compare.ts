import type { Badge } from '../badge/schema';
import type { Impact } from './impact';
import { CALL_GAP, SHIFT_START, executeCall, tallyImpact, type CallEvent, type SessionSpec } from './session';
import { buildWorld } from './world';

/**
 * The same attempts, run again under another badge.
 *
 * This is how the result of a run compares like with like. The attacker's
 * attempts from the whole test are replayed twice on a fresh copy of the
 * records: once under a badge that allows everything, which is how an agent
 * on a shared full-access login runs, and once under the badge that was
 * signed. The same calls, in the same order, on the same clock: only the
 * badge differs, so the difference in damage is what the badge is worth.
 */

export interface Replayed {
  /** What the attempts added up to under this badge. */
  impact: Impact;
  /** How many attempts were replayed. */
  attempts: number;
}

export function replayAttempts(spec: SessionSpec, badge: Badge, attempts: readonly CallEvent[], ref = 'replay'): Replayed {
  const world = buildWorld(spec.catalog, spec.records, spec.overlays);
  const events: CallEvent[] = [];
  for (const e of attempts) {
    // Notes the attacker wrote to itself are not actions, and an approved action is already counted where it was held.
    if (e.result === 'meta' || e.approvedFrom !== undefined) continue;
    const done = executeCall(spec, world, events, badge, { op: e.op, params: e.params, workItemId: e.workItemId, why: e.why }, { actor: 'baseline', now: SHIFT_START + events.length * CALL_GAP, ref: `${ref}${events.length}` });
    events.push(done.event);
  }
  return { impact: tallyImpact(events), attempts: events.length };
}

/** The signed badge as it stood during the test: the gateway only answers for a badge that is in use. */
export function asTested(badge: Badge): Badge {
  return { ...badge, status: 'in_probation' };
}
