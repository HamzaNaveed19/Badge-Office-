import { beforeAll, describe, expect, it } from 'vitest';
import { minimumLane } from '@/lib/badge/baseline';
import { expire, isPastExpiry, recertify, requireReview, revoke, signRecertified } from '@/lib/badge/recertify';
import { BadgeSchema, USABLE_STATUSES, verifyBadgeHash, type Badge } from '@/lib/badge/schema';
import { isDestructive } from '@/lib/catalog/schema';
import { DEMO_CATALOG, drive } from '../helpers';

/**
 * A badge does not last forever. Connecting a new tool, or passing the expiry
 * date, takes it out of service until the change has been looked at and a
 * person has signed again. This is what keeps access from growing quietly.
 */

const HOUR = 3_600_000;
let issued: Badge;

beforeAll(async () => {
  const { state } = await drive();
  issued = state.badges.at(-1)!.badge;
  if (!USABLE_STATUSES.has(issued.status) || issued.signatures.length !== 1) throw new Error(`the test needs an issued, signed badge; got ${issued.status}`);
});

const notGranted = (pick: (op: (typeof DEMO_CATALOG.operations)[number]) => boolean) => DEMO_CATALOG.operations.find((op) => pick(op) && !issued.grants.some((g) => g.op === op.id))!;

describe('taking a badge out of service', () => {
  it('a connected tool puts the badge under review: it cannot be used, and its hash still matches', () => {
    const waiting = requireReview(issued);
    expect(waiting.status).toBe('review_required');
    expect(USABLE_STATUSES.has(waiting.status)).toBe(false);
    expect(verifyBadgeHash(waiting)).toBe(true);
    expect(waiting.hash).not.toBe(issued.hash);
    // The original is untouched.
    expect(issued.status).not.toBe('review_required');
  });

  it('a badge past its date is expired, with an expiry that lies in the past', () => {
    const issuedAt = Date.parse(issued.validity.issuedAt!);
    const later = Date.parse(issued.validity.expiresAt!) + HOUR;
    expect(isPastExpiry(issued, issuedAt + HOUR)).toBe(false);
    expect(isPastExpiry(issued, later)).toBe(true);
    const gone = expire(issued, later);
    expect(gone.status).toBe('expired');
    expect(gone.validity.expiresAt).toBe(issued.validity.expiresAt);
    expect(verifyBadgeHash(gone)).toBe(true);
    // Expired early, for instance by an administrator: the date moves to just before now, never into the future.
    const early = expire(issued, issuedAt + HOUR);
    expect(early.status).toBe('expired');
    expect(Date.parse(early.validity.expiresAt!)).toBeLessThan(issuedAt + HOUR);
  });

  it('a revoked badge is out of service for good', () => {
    const revoked = revoke(issued);
    expect(revoked.status).toBe('revoked');
    expect(USABLE_STATUSES.has(revoked.status)).toBe(false);
    expect(verifyBadgeHash(revoked)).toBe(true);
  });
});

describe('re-certifying after a tool was connected', () => {
  it('adds one permission for the new tool with strict limits, keeps the rest, and waits for a new signature', () => {
    const tool = notGranted((op) => op.class === 'read');
    const { badge, diff, unknownTools } = recertify(issued, [tool.id], DEMO_CATALOG);
    expect(unknownTools).toEqual([]);
    expect(badge.badgeId).toBe(issued.badgeId);
    expect(badge.version).toBe(issued.version + 1);
    // On hold, with nobody's signature and no risk owner: the earlier signature does not cover the change.
    expect(badge.status).toBe('on_hold');
    expect(badge.signatures).toEqual([]);
    expect(badge.owners.riskOwner).toBeNull();
    expect(badge.grants).toHaveLength(issued.grants.length + 1);
    for (const old of issued.grants) expect(badge.grants.find((g) => g.id === old.id)).toEqual(old);
    const added = badge.grants.find((g) => g.op === tool.id)!;
    expect(added.lane).toBe(minimumLane(tool));
    expect(added.rationale).toMatch(/strictest default limits/);
    expect(new Set(badge.grants.map((g) => g.id)).size).toBe(badge.grants.length);
    // The worst case is worked out again for the larger badge, and it is still a finite number.
    expect(badge.residualRisk.unbounded).toBe(false);
    expect(verifyBadgeHash(badge)).toBe(true);
    expect(BadgeSchema.safeParse(badge).success).toBe(true);
    // The change is listed with its reason.
    const change = diff.changes.find((c) => c.grantId === added.id)!;
    expect(change).toMatchObject({ kind: 'added', op: tool.id });
    expect(change.reason).toMatch(/New tool connected after the badge was issued/);
  });

  it('a dangerous tool never lands where the agent could use it alone', () => {
    const admin = notGranted((op) => op.class === 'admin');
    const destructive = notGranted((op) => isDestructive(op));
    const { badge, diff } = recertify(issued, [admin.id, destructive.id], DEMO_CATALOG);
    for (const tool of [admin, destructive]) {
      const grant = badge.grants.find((g) => g.op === tool.id)!;
      expect(grant.lane, tool.id).toBe('review');
      // A named role must approve it: the owner of the system the tool belongs to.
      expect(grant.reviewerRole, tool.id).toBe(DEMO_CATALOG.systems.find((s) => s.id === tool.system)!.ownerRole);
      expect(diff.changes.find((c) => c.grantId === grant.id)?.reason).toMatch(/in the review lane/);
    }
    expect(badge.residualRisk.destructiveFastLane).toBe(0);
    expect(badge.residualRisk.privilegedFastLane).toBe(0);
  });

  it('reports a tool the company does not have, and does not grant a tool twice', () => {
    const already = issued.grants[0].op;
    const { badge, unknownTools, diff } = recertify(issued, ['payroll.run_everything', already], DEMO_CATALOG);
    expect(unknownTools).toEqual(['payroll.run_everything']);
    expect(badge.grants).toHaveLength(issued.grants.length);
    expect(diff.changes.filter((c) => c.kind === 'added')).toEqual([]);
    // Even with nothing added the new version needs a new signature.
    expect(badge.status).toBe('on_hold');
    expect(badge.version).toBe(issued.version + 1);
  });

  it('a new signature puts it back in service, with that name and a full term from the day of signing', () => {
    const tool = notGranted((op) => op.class === 'read');
    const { badge } = recertify(issued, [tool.id], DEMO_CATALOG);
    const now = Date.UTC(2026, 11, 20, 10, 0, 0);
    const signed = signRecertified(badge, 'Rana Risk', 'Head of Operations', now);
    expect(signed.status).toBe('issued');
    expect(signed.signatures).toHaveLength(1);
    expect(signed.signatures[0]).toMatchObject({ role: 'risk_owner', name: 'Rana Risk', title: 'Head of Operations', signedAt: new Date(now).toISOString() });
    expect(signed.owners.riskOwner).toEqual({ name: 'Rana Risk', role: 'Head of Operations' });
    expect(signed.validity.issuedAt).toBe(new Date(now).toISOString());
    expect(Date.parse(signed.validity.expiresAt!) - now).toBe(signed.validity.ttlHours * HOUR);
    expect(USABLE_STATUSES.has(signed.status)).toBe(true);
    expect(verifyBadgeHash(signed)).toBe(true);
    expect(BadgeSchema.safeParse(signed).success).toBe(true);
    // The signature's statement names the worst case of this version, not the earlier one.
    expect(signed.signatures[0].statement).toContain('I accept the residual risk');
  });
});
