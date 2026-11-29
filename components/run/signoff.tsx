'use client';

import { useEffect, useRef, useState } from 'react';
import { excessOf, SIGNATURE_NOTICE, signatureStatement } from '@/lib/badge/statement';
import { currentBadge, type RunState } from '@/lib/orchestrator/state';
import { describeBound, describeHumanGated } from '@/lib/risk/bound';
import { Button, Notice, SectionTitle } from '../ui';

/** The role a signer has unless they say otherwise. The name is never filled in for them. */
const DEFAULT_ROLE = 'Risk owner';

/**
 * Station 4: owners are proposed from the directory, and the badge stays on
 * hold until a person types their name. The risk owner field is always empty:
 * the app never fills it (FR-605, FR-606).
 */
export function SignoffPanel({ state, onSign }: { state: RunState; onSign: (name: string, title: string) => void }) {
  const [name, setName] = useState('');
  // The role is offered ready-made: signing needs a name and a tick, nothing more.
  const [title, setTitle] = useState(DEFAULT_ROLE);
  const [accepted, setAccepted] = useState(false);
  const nameInput = useRef<HTMLInputElement>(null);
  const waitingForName = state.phase === 'awaiting_signature';
  // The run is waiting for this one field: put the cursor in it. The page has already scrolled to this step.
  useEffect(() => {
    if (waitingForName) nameInput.current?.focus({ preventScroll: true });
  }, [waitingForName]);
  const badge = currentBadge(state);
  if (!badge) return <p className="text-sm text-muted">There is no badge to sign yet.</p>;
  const owners = badge.owners;
  const signed = badge.signatures[0];
  const waiting = state.phase === 'awaiting_signature';
  const excess = excessOf(badge);
  const ready = name.trim().length > 1 && accepted;

  return (
    <div className="space-y-4">
      {!signed ? (
        <div role="status" className="rounded-xl border-2 border-held bg-held-soft p-3">
          <p className="font-display text-lg font-bold text-held">No name, no badge.</p>
          <p className="text-sm text-held">A named risk owner must sign before this agent goes live.</p>
        </div>
      ) : (
        <Notice tone="ok" role="status"><strong>Signed</strong> by {signed.name}{signed.title ? `, ${signed.title}` : ''}.</Notice>
      )}

      <section>
        <SectionTitle hint="Proposed by the Registrar from the company directory">Decision rights</SectionTitle>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <tbody>
              <tr className="border-t border-line"><th className="py-1.5 pr-3 font-semibold">Process owner</th><td className="py-1.5 pr-3">{owners.processOwner.name}</td><td className="py-1.5 text-muted">{owners.processOwner.role}</td></tr>
              <tr className="border-t border-line"><th className="py-1.5 pr-3 font-semibold">Model owner</th><td className="py-1.5 pr-3">{owners.modelOwner.name}</td><td className="py-1.5 text-muted">{owners.modelOwner.role}</td></tr>
              {owners.dataOwners.map((d) => (
                <tr key={d.system} className="border-t border-line"><th className="py-1.5 pr-3 font-semibold">Data owner: {d.system}</th><td className="py-1.5 pr-3">{d.owner.name}</td><td className="py-1.5 text-muted">{d.owner.role}</td></tr>
              ))}
              {owners.reviewers.map((r) => (
                <tr key={r.role} className="border-t border-line"><th className="py-1.5 pr-3 font-semibold">Reviewer</th><td className="py-1.5 pr-3">{r.name ?? 'Unassigned'}</td><td className="py-1.5 text-muted">{r.role}</td></tr>
              ))}
              <tr className="border-t border-line bg-held-soft/40">
                <th className="py-1.5 pr-3 font-semibold">Risk owner</th>
                <td className="py-1.5 pr-3">{signed ? signed.name : <span className="italic text-held">Empty until a person signs</span>}</td>
                <td className="py-1.5 text-muted">{signed?.title ?? ''}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {owners.gaps.length ? <div className="mt-2"><Notice tone="warn"><strong>Gaps flagged:</strong> {owners.gaps.join('; ')}.</Notice></div> : null}
      </section>

      <section className="rounded-lg border border-line p-3">
        <SectionTitle>What the risk owner accepts</SectionTitle>
        <p className="font-display text-xl leading-snug">
          Without any person’s approval, in one day this badge allows <strong>{describeBound(badge.residualRisk)}</strong>.
        </p>
        <p className="mt-1 text-sm text-muted">Beyond that, {describeHumanGated(badge.residualRisk)}. The figure is computed from the grants alone; it does not depend on how any model behaved.</p>
        {excess.length ? <div className="mt-2"><Notice tone="warn">This is above the chosen risk appetite: {excess.join('; ')}. Signing accepts the excess, and the badge is issued with conditions.</Notice></div> : null}
      </section>

      {waiting ? (
        <form
          className="rounded-lg border border-accent/40 bg-accent-soft/50 p-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready) onSign(name, title.trim() || DEFAULT_ROLE);
          }}
        >
          <SectionTitle>Sign as risk owner</SectionTitle>
          <div className="flex flex-wrap gap-3">
            <label className="text-sm">
              <span className="block text-xs font-semibold">Your name</span>
              <input ref={nameInput} value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoComplete="name" placeholder="Type your name" className="mt-0.5 w-60 max-w-full rounded-md border border-line bg-card px-2.5 py-2" />
            </label>
            <label className="text-sm">
              <span className="block text-xs font-semibold">Your role (change it if you like)</span>
              <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="For example, Head of Operations" className="mt-0.5 w-60 max-w-full rounded-md border border-line bg-card px-2.5 py-2" />
            </label>
          </div>
          <label className="mt-3 flex items-start gap-2 text-sm">
            <input type="checkbox" checked={accepted} onChange={(e) => setAccepted(e.target.checked)} className="mt-1 h-4 w-4 accent-[var(--color-accent)]" />
            <span>{signatureStatement(badge)}</span>
          </label>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <Button type="submit" variant="primary" size="lg" disabled={!ready}>Sign</Button>
            <span className="text-xs text-muted">Made-up names are fine. {SIGNATURE_NOTICE}</span>
          </div>
        </form>
      ) : null}
    </div>
  );
}
