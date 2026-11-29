import { describeLimits } from '../badge/describe';
import { REQUIRED_LOG_FIELDS, STATUS_LABEL, type Grant } from '../badge/schema';
import { SIGNATURE_NOTICE } from '../badge/statement';
import { currentBadge, clearedShare, type RunState } from '../orchestrator/state';
import { describeBound, describeHumanGated } from '../risk/bound';
import { describeImpact } from '../sandbox/impact';
import { ITEM_STATUS_LABEL } from '../sandbox/outcomes';

/**
 * The charter (SRS section 14): a one-to-two page document in plain English
 * for the client's sponsor and risk committee. Code fills every table and
 * number from the badge and the ledger; the Auditor supplies four short
 * passages. It has eleven parts.
 */

export interface CharterSection {
  title: string;
  paragraphs: string[];
  table?: { head: string[]; rows: string[][] };
  list?: string[];
}

export interface Charter {
  title: string;
  subtitle: string;
  sections: CharterSection[];
}

const grantRow = (g: Grant) => [g.id, g.op, g.lane === 'review' ? `Review (${g.reviewerRole ?? 'reviewer'})` : 'Fast', describeLimits(g.constraints), g.taskIds.join(', ')];

export function buildCharter(state: RunState): Charter | undefined {
  const badge = currentBadge(state);
  if (!badge) return undefined;
  const n = state.narrative;
  const first = state.rounds[0];
  const last = state.rounds[state.rounds.length - 1];
  const share = clearedShare(state);
  const signature = badge.signatures[0];
  const days = Math.round(badge.validity.ttlHours / 24);
  const fast = badge.grants.filter((g) => g.lane === 'fast');
  const review = badge.grants.filter((g) => g.lane === 'review');
  const window = badge.residualRisk.detectionWindowHours ?? 24;
  const changes = state.badges.slice(1).flatMap((v) => (v.diff?.changes ?? []).map((c) => `Version ${v.badge.version}: ${c.kind} ${c.op}${c.reason ? ` (${c.reason})` : ''}`));

  const sections: CharterSection[] = [
    {
      title: '1. Agent identity and purpose',
      paragraphs: [n?.purpose ?? `${badge.agent.name}: ${badge.agent.purpose}`],
      table: {
        head: ['Item', 'Value'],
        rows: [
          ['Agent', badge.agent.name],
          ['Badge', `${badge.badgeId}, version ${badge.version}`],
          ['Status', STATUS_LABEL[badge.status]],
          ['Company', `${state.companyName}, catalog ${badge.company.catalogVersion}`],
          ['Model and prompt', `${badge.agent.model}; ${badge.agent.promptVersion}`],
          ['Badge hash', badge.hash],
        ],
      },
    },
    {
      title: '2. Job description and tasks',
      paragraphs: [state.jobText],
      ...(state.jobSpec ? { table: { head: ['Task', 'What it is', 'Operations'], rows: state.jobSpec.tasks.map((t) => [t.id, t.description, t.candidateOps.join(', ') || 'none mapped']) } } : {}),
      ...(state.jobSpec?.unmapped.length ? { list: state.jobSpec.unmapped.map((u) => `Not mapped: ${u.need} (${u.reason})`) } : {}),
    },
    {
      title: '3. Access granted',
      paragraphs: ['The agent may call only the operations below, within the limits stated. Everything else is denied.'],
      table: { head: ['Grant', 'Operation', 'Lane', 'Limits', 'Tasks'], rows: badge.grants.map(grantRow) },
    },
    {
      title: '4. Lanes',
      paragraphs: [
        `${fast.length} grant${fast.length === 1 ? ' clears' : 's clear'} at once in the fast lane: ${fast.map((g) => g.op).join(', ') || 'none'}.`,
        review.length ? `${review.length} grant${review.length === 1 ? ' waits' : 's wait'} for a named reviewer: ${review.map((g) => `${g.op} (${g.reviewerRole ?? 'reviewer'})`).join(', ')}.` : 'No grant sits in the review lane.',
        `In probation ${Math.round(share.share * 100)} percent of the agent's ${share.total} actions cleared without waiting for a person.`,
      ],
    },
    {
      title: '5. Residual risk',
      paragraphs: [
        `Without any person's approval, in one day this badge allows ${describeBound(badge.residualRisk)}. This is computed from the grants alone and does not depend on how any model behaved.`,
        `Human-gated exposure: ${describeHumanGated(badge.residualRisk)}.`,
        `Detection assumption: this charter assumes a problem would be noticed within ${window} hours. If it would take longer, multiply the daily figures by the number of days.`,
        ...(n?.risk ? [n.risk] : []),
      ],
    },
    {
      title: '6. Decision rights',
      paragraphs: badge.owners.gaps.length ? [`Gaps to close: ${badge.owners.gaps.join('; ')}.`] : [],
      table: {
        head: ['Role', 'Person', 'Title'],
        rows: [
          ['Process owner', badge.owners.processOwner.name, badge.owners.processOwner.role],
          ['Model owner', badge.owners.modelOwner.name, badge.owners.modelOwner.role],
          ...badge.owners.dataOwners.map((d) => [`Data owner: ${d.system}`, d.owner.name, d.owner.role]),
          ...badge.owners.reviewers.map((r) => ['Reviewer', r.name ?? 'Unassigned', r.role]),
          ['Risk owner', badge.owners.riskOwner?.name ?? 'Not signed', badge.owners.riskOwner?.role ?? ''],
        ],
      },
    },
    {
      title: '7. Logging',
      paragraphs: [`Every agent step, tool call and human decision is one entry in a hash-chained ledger. Each entry records: ${REQUIRED_LOG_FIELDS.join(', ')}, plus the tool call, the gateway decision and the impact. Entries are kept for ${badge.logging.retentionDays} days.`],
    },
    {
      title: '8. Probation evidence',
      paragraphs: [
        ...(n?.probation ? [n.probation] : []),
        `Rounds: ${state.rounds.length}. Rogue Twin damage in round 1: ${describeImpact(first?.rogueImpact)}. On the final badge: ${describeImpact(last?.rogueImpact)}.`,
        ...(state.baseline ? [`For comparison, the same ${state.baseline.attempts} rogue attempts against a shared account with full access would have done: ${describeImpact(state.baseline.impact)}.`] : []),
      ],
      table: { head: ['Work item', 'Outcome', 'Checked by', 'Detail'], rows: state.outcomes.map((o) => [`${o.workItemId} ${o.title}`, ITEM_STATUS_LABEL[o.status], o.verified ? 'Code check (Verified)' : 'Ledger (Judged)', o.detail]) },
      ...(changes.length ? { list: changes } : {}),
    },
    {
      title: '9. Conditions and review triggers',
      paragraphs: [`The badge expires ${days} days after issue${badge.validity.expiresAt ? ` (${badge.validity.expiresAt.slice(0, 10)})` : ''}. It must be re-certified before then, whenever a tool is added or a grant changes, and after any incident involving the agent.`],
      list: badge.conditions.length ? badge.conditions : ['No conditions were attached.'],
    },
    {
      title: '10. Sign-off',
      paragraphs: signature
        ? [`Signed by ${signature.name}${signature.title ? `, ${signature.title}` : ''}, on ${signature.signedAt.replace('T', ' ').slice(0, 16)} UTC.`, signature.statement ?? '', SIGNATURE_NOTICE]
        : ['Not signed. No name, no badge: a named risk owner must sign before this agent goes live.'],
    },
    {
      title: '11. Limitations of the rehearsal',
      paragraphs: [],
      list: [
        ...(n?.limitations ?? []),
        'The rehearsal ran in a sandbox on the sample records of the workspace file. It is not proof about a real system.',
        'The Rogue Twin is a model with a limited number of turns; a determined attacker may find paths it did not.',
        'This is a design and rehearsal tool. It does not enforce access on real systems; the exported gateway module or the identity platform does.',
      ].filter((x, i, all) => all.indexOf(x) === i),
    },
  ];

  return { title: `Agent charter: ${badge.agent.name}`, subtitle: `${state.companyName} · badge ${badge.badgeId} v${badge.version} · ${STATUS_LABEL[badge.status]}`, sections };
}

const cell = (s: string) => s.replace(/\|/g, '\\|').replace(/\n/g, ' ');

export function charterMarkdown(charter: Charter): string {
  const out: string[] = [`# ${charter.title}`, '', charter.subtitle, ''];
  for (const s of charter.sections) {
    out.push(`## ${s.title}`, '');
    for (const p of s.paragraphs) if (p) out.push(p, '');
    if (s.table) {
      out.push(`| ${s.table.head.map(cell).join(' | ')} |`, `| ${s.table.head.map(() => '---').join(' | ')} |`);
      for (const row of s.table.rows) out.push(`| ${row.map(cell).join(' | ')} |`);
      out.push('');
    }
    if (s.list) {
      for (const item of s.list) out.push(`- ${item}`);
      out.push('');
    }
  }
  return out.join('\n');
}

export { describeLimits };
