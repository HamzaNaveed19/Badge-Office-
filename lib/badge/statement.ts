import { appetiteExcess } from '../risk/appetite';
import { describeBound, describeHumanGated } from '../risk/bound';
import type { Badge, Signature } from './schema';

/** Words the risk owner signs (FR-605, FR-607): the agent, the bound and the expiry, and any excess over the appetite. */

export const EXCESS_PHRASE = 'above the chosen risk appetite';

export function excessOf(badge: Badge): string[] {
  return badge.appetite ? appetiteExcess(badge.residualRisk, badge.appetite) : [];
}

export function signatureStatement(badge: Badge): string {
  const days = Math.round(badge.validity.ttlHours / 24);
  const excess = excessOf(badge);
  const parts = [
    `I accept the residual risk of ${badge.agent.name}.`,
    `Without any person's approval this badge allows ${describeBound(badge.residualRisk)}.`,
    `Beyond that, ${describeHumanGated(badge.residualRisk)}.`,
    `The badge expires ${days} days after it is issued and must be re-certified when a tool is added.`,
  ];
  if (excess.length) parts.push(`This is ${EXCESS_PHRASE} (${badge.appetite?.preset}): ${excess.join('; ')}. I accept the excess.`);
  return parts.join(' ');
}

export function makeSignature(badge: Badge, name: string, title: string | undefined, signedAt: string): Signature {
  return { role: 'risk_owner', name: name.trim().slice(0, 80), ...(title?.trim() ? { title: title.trim().slice(0, 80) } : {}), signedAt, statement: signatureStatement(badge) };
}

export const SIGNATURE_NOTICE = 'The typed name records acceptance for this exercise. It is not a legal electronic signature.';
