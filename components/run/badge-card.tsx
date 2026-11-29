'use client';

import { describeLimits } from '@/lib/badge/describe';
import type { Badge } from '@/lib/badge/schema';
import type { Charter } from '@/lib/export/charter';
import { describeBound, describeHumanGated } from '@/lib/risk/bound';
import { DecisionTag, Op, shortDate, StatusStamp } from '../ui';

/** The badge as a card: agent, purpose, grants by lane, limits, owners, risk owner, expiry and status (FR-701). */
export function BadgeCard({ badge, companyName }: { badge: Badge; companyName: string }) {
  const fast = badge.grants.filter((g) => g.lane === 'fast');
  const review = badge.grants.filter((g) => g.lane === 'review');
  const signature = badge.signatures[0];
  return (
    <article aria-label="Badge" className="relative overflow-hidden rounded-2xl border-2 border-ink/80 bg-card shadow-[4px_4px_0_0_rgba(26,35,46,0.15)]">
      <div className="flex items-center justify-between gap-3 bg-ink px-4 py-2 text-card">
        <span className="font-mono text-xs uppercase tracking-widest">Badge Office · agent access badge</span>
        <span aria-hidden="true" className="h-2.5 w-10 rounded-full bg-card/30" />
      </div>
      <div className="grid gap-4 p-4 md:grid-cols-[1fr_auto]">
        <div className="min-w-0">
          <h3 className="font-display text-2xl font-bold leading-tight">{badge.agent.name}</h3>
          <p className="text-sm text-muted">{badge.agent.purpose}</p>
          <p className="mt-1 text-xs text-muted">{companyName} · {badge.badgeId} · version {badge.version} · model {badge.agent.model}</p>
        </div>
        <div className="flex items-start justify-end"><StatusStamp status={badge.status} /></div>
      </div>

      <div className="grid gap-4 border-t border-line p-4 md:grid-cols-2">
        <div>
          <h4 className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted"><DecisionTag tone="cleared" label="Fast lane" /> clears at once</h4>
          <ul className="space-y-1.5 text-sm">
            {fast.map((g) => (
              <li key={g.id}><Op>{g.op}</Op><span className="block text-xs text-muted">{describeLimits(g.constraints)}</span></li>
            ))}
            {fast.length === 0 ? <li className="text-muted">Nothing clears without a person.</li> : null}
          </ul>
        </div>
        <div>
          <h4 className="mb-1 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-muted"><DecisionTag tone="held" label="Review lane" /> waits for a named person</h4>
          <ul className="space-y-1.5 text-sm">
            {review.map((g) => (
              <li key={g.id}><Op>{g.op}</Op> <span className="text-xs">→ {g.reviewerRole ?? 'reviewer'}</span><span className="block text-xs text-muted">{describeLimits(g.constraints)}</span></li>
            ))}
            {review.length === 0 ? <li className="text-muted">No grant sits in the review lane.</li> : null}
          </ul>
        </div>
      </div>

      <div className="grid gap-x-6 gap-y-2 border-t border-line p-4 text-sm md:grid-cols-2">
        <p><span className="font-semibold">Bound per day: </span>{describeBound(badge.residualRisk)}.</p>
        <p><span className="font-semibold">Human-gated: </span>{describeHumanGated(badge.residualRisk)}.</p>
        <p><span className="font-semibold">Everything else: </span>denied by default.</p>
        <p><span className="font-semibold">Calls: </span>at most {badge.globalLimits.maxCallsPerMinute} a minute, {badge.globalLimits.maxCallsPerDay} a day.</p>
        <p><span className="font-semibold">Process owner: </span>{badge.owners.processOwner.name} <span className="text-muted">({badge.owners.processOwner.role})</span></p>
        <p><span className="font-semibold">Model owner: </span>{badge.owners.modelOwner.name} <span className="text-muted">({badge.owners.modelOwner.role})</span></p>
        <p><span className="font-semibold">Risk owner: </span>{signature ? <>{signature.name}{signature.title ? <span className="text-muted"> ({signature.title})</span> : null}</> : <span className="text-held">not signed</span>}</p>
        <p><span className="font-semibold">Expiry: </span>{badge.validity.expiresAt ? `${shortDate(badge.validity.expiresAt)} (${Math.round(badge.validity.ttlHours / 24)} days)` : `${Math.round(badge.validity.ttlHours / 24)} days after issue`}</p>
      </div>
      {badge.conditions.length ? (
        <div className="border-t border-line bg-held-soft/50 p-4 text-sm">
          <p className="font-semibold text-held">Conditions</p>
          <ul className="mt-1 list-disc space-y-0.5 pl-5">{badge.conditions.map((c, i) => <li key={i} className="break-words">{c}</li>)}</ul>
        </div>
      ) : null}
      <p className="border-t border-line px-4 py-2 font-mono text-[11px] text-muted break-all">sha256 {badge.hash}</p>
    </article>
  );
}

/** The charter laid out for reading and for A4 print (FR-703). */
export function CharterView({ charter }: { charter: Charter }) {
  return (
    <article className="print-area mx-auto max-w-3xl rounded-lg border border-line bg-white p-6 text-[14px] leading-relaxed text-ink">
      <header className="mb-4 border-b-2 border-ink pb-3">
        <p className="font-mono text-[11px] uppercase tracking-widest text-muted">Badge Office · agent charter</p>
        <h2 className="font-display text-2xl font-bold">{charter.title}</h2>
        <p className="text-sm text-muted">{charter.subtitle}</p>
      </header>
      {charter.sections.map((s) => (
        <section key={s.title} className="mb-4">
          <h3 className="mb-1 font-display text-base font-bold">{s.title}</h3>
          {s.paragraphs.filter(Boolean).map((p, i) => <p key={i} className="mb-1.5">{p}</p>)}
          {s.table ? (
            <table className="mb-1.5 w-full border-collapse text-left text-[12.5px]">
              <thead>
                <tr>{s.table.head.map((h) => <th key={h} className="border border-line bg-sunk/60 px-1.5 py-1 font-semibold">{h}</th>)}</tr>
              </thead>
              <tbody>
                {s.table.rows.map((row, i) => (
                  <tr key={i}>{row.map((cell, j) => <td key={j} className="break-words border border-line px-1.5 py-1 align-top">{cell}</td>)}</tr>
                ))}
              </tbody>
            </table>
          ) : null}
          {s.list ? <ul className="list-disc space-y-0.5 pl-5">{s.list.map((x, i) => <li key={i} className="break-words">{x}</li>)}</ul> : null}
        </section>
      ))}
      <footer className="mt-4 border-t border-line pt-2 text-[11px] text-muted">
        This badge comes from a rehearsal on sample records. It describes what the agent should be allowed to do; it does not itself enforce access on real systems.
      </footer>
    </article>
  );
}
