import { findOp, type Catalog } from '../catalog/schema';
import { assembleBadge, highestGrantNumber, minimumLane, strictConstraints } from './baseline';
import { diffBadges, type BadgeDiff } from './diff';
import { sealBadge, type Badge, type Grant } from './schema';
import { makeSignature } from './statement';

/**
 * Re-certification (F-28, flow H). A badge is not forever: connecting a new
 * tool or passing the expiry date takes it out of service until the change is
 * re-provisioned and a person signs again. This controls scope creep.
 */

const HOUR = 3_600_000;

/** Connecting a tool to an issued badge sets it to Review required (FR-907). */
export function requireReview(badge: Badge): Badge {
  return sealBadge({ ...badge, status: 'review_required' });
}

/** Past its expiry a badge is Expired, and the gateway denies every call (FR-908). */
export function expire(badge: Badge, now: number): Badge {
  const expiresAt = badge.validity.expiresAt && Date.parse(badge.validity.expiresAt) < now ? badge.validity.expiresAt : new Date(now - 1000).toISOString();
  return sealBadge({ ...badge, status: 'expired', validity: { ...badge.validity, expiresAt } });
}

/** A revoked badge is out of service for good. */
export function revoke(badge: Badge): Badge {
  return sealBadge({ ...badge, status: 'revoked' });
}

export function isPastExpiry(badge: Badge, now: number): boolean {
  return !!badge.validity.expiresAt && now > Date.parse(badge.validity.expiresAt);
}

export interface Recertification {
  /** The next version, on hold until a person signs. */
  badge: Badge;
  diff: BadgeDiff;
  unknownTools: string[];
}

/**
 * Re-provision only the change: each newly connected tool gets one grant with
 * the strictest default limits and the lowest lane code allows. Everything
 * else is carried over. The result is on hold, with no signature.
 */
export function recertify(badge: Badge, addedTools: readonly string[], catalog: Catalog): Recertification {
  const grants: Grant[] = badge.grants.map((g) => ({ ...g }));
  const reasons: Record<string, string> = {};
  const unknownTools: string[] = [];
  let next = highestGrantNumber(grants);
  const taskIds = [...new Set(grants.flatMap((g) => g.taskIds))].slice(0, 1);
  for (const opId of addedTools) {
    const op = findOp(catalog, opId);
    if (!op) {
      unknownTools.push(opId);
      continue;
    }
    if (grants.some((g) => g.op === opId)) continue;
    const lane = minimumLane(op);
    const id = `g${++next}`;
    const reviewerRole = lane === 'review' ? catalog.systems.find((s) => s.id === op.system)?.ownerRole : undefined;
    grants.push({ id, op: opId, taskIds: taskIds.length ? taskIds : ['T1'], lane, ...(reviewerRole ? { reviewerRole } : {}), rationale: 'Connected after issue; strictest default limits', constraints: strictConstraints(op, lane) });
    reasons[id] = `New tool connected after the badge was issued. Granted with the strictest default limits${lane === 'review' ? ', in the review lane' : ''}.`;
  }
  const fresh = assembleBadge({
    badgeId: badge.badgeId,
    version: badge.version + 1,
    status: 'on_hold',
    agent: badge.agent,
    catalog,
    grants,
    globalLimits: badge.globalLimits,
    ttlHours: badge.validity.ttlHours,
    owners: { ...badge.owners, riskOwner: null },
    appetite: badge.appetite,
    signatures: [],
    conditions: [],
  });
  return { badge: fresh, diff: diffBadges(badge, fresh, reasons), unknownTools };
}

/** A new signature puts the re-certified badge back in service with a fresh expiry. */
export function signRecertified(badge: Badge, name: string, title: string, now: number): Badge {
  const signedAt = new Date(now).toISOString();
  const signature = makeSignature(badge, name, title, signedAt);
  return sealBadge({
    ...badge,
    status: 'issued',
    signatures: [signature],
    owners: { ...badge.owners, riskOwner: { name: signature.name, role: signature.title ?? 'Risk owner' } },
    validity: { ttlHours: badge.validity.ttlHours, issuedAt: signedAt, expiresAt: new Date(now + badge.validity.ttlHours * HOUR).toISOString() },
  });
}
