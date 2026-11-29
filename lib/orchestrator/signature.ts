import type { Signature } from '../badge/schema';
import type { LedgerDraft } from '../ledger/ledger';

/** The ledger entry written when the risk owner signs. Shared by live runs and replays. */
export function signatureEntry(signature: Signature): LedgerDraft {
  return {
    ts: signature.signedAt,
    kind: 'human_decision',
    actor: { type: 'human', id: 'risk_owner', name: signature.name },
    input: { summary: 'Sign-off panel: the bound in plain words', full: signature.statement ?? '' },
    output: { summary: `${signature.name}${signature.title ? ` (${signature.title})` : ''} signed as risk owner`, full: signature.statement ?? '' },
    station: 4,
  };
}
