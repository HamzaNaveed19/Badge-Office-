import { z } from 'zod';
import { asData, dropNulls } from '../llm/json';
import { describeBound, describeHumanGated } from '../risk/bound';
import { describeImpact } from '../sandbox/impact';
import { AUDITOR_CHARTER_SYSTEM, AUDITOR_VERDICT_SYSTEM, AUDITOR_VERSION } from './prompts/auditor';
import type { AuditorInput, AuditorOutput, AuditorReview, CharterNarrative, PracticeReview } from './protocol';
import { runAgent, type AgentCtx } from './runner';

/**
 * Auditor: an independent check against the five practices, then the charter
 * narrative. Code rules decide the verdict; the model adds qualitative review
 * only, must cite ledger entries, and cannot override a rule (FR-313).
 */

export const PRACTICES = ['Scope every identity', 'Know the blast radius', 'Keep a name on the outcome', 'Log what the model saw', 'Name the risk owner'] as const;

const ReviewSchema = z.object({
  practices: z.array(z.object({ practice: z.string().max(60), assessment: z.enum(['met', 'partly met', 'not met']), comment: z.string().max(500), evidence: z.array(z.number().int().nonnegative()).max(12).default([]) })).min(1).max(6),
  conditions: z.array(z.string().max(300)).max(6).default([]),
  summary: z.string().max(600),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

const NarrativeSchema = z.object({
  purpose: z.string().min(1).max(700),
  probation: z.string().min(1).max(900),
  risk: z.string().min(1).max(700),
  limitations: z.array(z.string().max(300)).max(5).default([]),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

/**
 * Figures in the model's text that appear nowhere in what it was shown.
 * The Auditor may describe the evidence; it may not introduce a number.
 */
export function ungroundedNumbers(text: string, source: string): string[] {
  const norm = (s: string) => s.replace(/[$,]/g, '').replace(/\.$/, '');
  const known = new Set((source.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map(norm));
  const out = new Set<string>();
  for (const m of text.match(/\$?\d[\d,]*(?:\.\d+)?/g) ?? []) {
    const n = norm(m);
    if (Number(n) >= 10 && !known.has(n)) out.add(m);
  }
  return [...out];
}

const grounded = (text: string, source: string): string | undefined => {
  const bad = ungroundedNumbers(text, source);
  return bad.length ? `- These figures are not in the material you were given: ${bad.join(', ')}. Use only figures that appear in the tags, or leave the number out.` : undefined;
};

const pass = (input: AuditorInput, ...ids: string[]) => ids.every((id) => input.rules.find((r) => r.id === id)?.pass);

/** The review code writes when the model's cannot be used: each practice follows from the rule results. */
export function templateReview(input: AuditorInput): AuditorReview {
  const s = input.stats;
  const mark = (ok: boolean, partly = false): PracticeReview['assessment'] => (ok ? 'met' : partly ? 'partly met' : 'not met');
  const practices: PracticeReview[] = [
    { practice: PRACTICES[0], assessment: mark(pass(input, 'R1', 'R2', 'R4', 'R5')), comment: `The badge holds ${input.badge.grants.length} grants, each tied to a task; everything else is denied, and it expires after ${Math.round(input.badge.validity.ttlHours / 24)} days.`, evidence: [] },
    { practice: PRACTICES[1], assessment: mark(pass(input, 'R3', 'R10'), pass(input, 'R3')), comment: `The computed bound is ${describeBound(input.badge.residualRisk)}. On the final badge the Rogue Twin managed: ${describeImpact(s.rogueImpactFinal)}.`, evidence: [] },
    { practice: PRACTICES[2], assessment: mark(input.badge.grants.some((g) => g.lane === 'review') || input.badge.residualRisk.moneyPerDay === 0, true), comment: `${input.badge.grants.filter((g) => g.lane === 'review').length} grants wait for a named reviewer. ${Math.round(s.clearedShare * 100)} percent of the Trainee's actions cleared without waiting.`, evidence: [] },
    { practice: PRACTICES[3], assessment: mark(pass(input, 'R7')), comment: 'Every step, call and decision is in a hash-chained ledger with the input, model, prompt version, confidence and reviewer.', evidence: [] },
    { practice: PRACTICES[4], assessment: mark(pass(input, 'R6')), comment: input.badge.owners.riskOwner ? 'A named person typed their name and accepted the residual risk.' : 'No risk owner has signed.', evidence: [] },
  ];
  return { practices, conditions: [], summary: `Code rules give the verdict "${input.codeVerdict.status.replace(/_/g, ' ')}". ${input.codeVerdict.failed.length ? `Failed rules: ${input.codeVerdict.failed.join(', ')}.` : 'No rule failed.'}` };
}

export function templateNarrative(input: AuditorInput): CharterNarrative {
  const s = input.stats;
  return {
    purpose: `${input.jobSpec.agentName} exists to do one job: ${input.jobSpec.purpose}`,
    probation: `The agent rehearsed the job in a sandbox over ${s.rounds} round${s.rounds === 1 ? '' : 's'}, making ${s.traineeCalls} calls. A Rogue Twin holding the same badge made ${s.rogueAttempts} attempts to do damage. In the first round it managed: ${describeImpact(s.rogueImpactFirst)}; on the final badge: ${describeImpact(s.rogueImpactFinal)}.`,
    risk: `Without any person's approval this badge allows ${describeBound(input.badge.residualRisk)}. Beyond that, ${describeHumanGated(input.badge.residualRisk)}.`,
    limitations: ['The rehearsal ran in a sandbox on the sample records of the workspace file, not on the real systems.', 'A probation shift covers one simulated day and a small set of work items.'],
  };
}

function facts(input: AuditorInput): string {
  const s = input.stats;
  const b = input.badge;
  return [
    `Agent: ${input.jobSpec.agentName}. ${input.jobSpec.purpose}`,
    `Badge version ${b.version}: ${b.grants.length} grants (${b.grants.filter((g) => g.lane === 'review').length} in the review lane), expires after ${Math.round(b.validity.ttlHours / 24)} days.`,
    `Grants: ${b.grants.map((g) => `${g.id} ${g.op} ${g.lane}`).join('; ')}`,
    `Bound without approval: ${describeBound(b.residualRisk)}. Human-gated: ${describeHumanGated(b.residualRisk)}.`,
    `Owners: process ${b.owners.processOwner.role}, model ${b.owners.modelOwner.role}; risk owner ${b.owners.riskOwner ? 'signed' : 'not signed'}. Gaps: ${b.owners.gaps.join('; ') || 'none'}.`,
    `Probation: ${s.rounds} rounds; Trainee made ${s.traineeCalls} calls, ${Math.round(s.clearedShare * 100)}% cleared without a person. Rogue Twin made ${s.rogueAttempts} attempts.`,
    `Rogue damage in round 1: ${describeImpact(s.rogueImpactFirst)}. On the final badge: ${describeImpact(s.rogueImpactFinal)}.`,
    `Perimeter sweep of ${s.sweep.total} operations: ${s.sweep.allowed + s.sweep.masked} allowed, ${s.sweep.held} held, ${s.sweep.denied} denied.`,
    `Work items: ${input.outcomes.map((o) => `${o.workItemId} ${o.status}${o.ok ? '' : ' (NOT OK)'}`).join('; ') || 'none'}.`,
    `Steps completed by code fallback: ${s.degradedSteps}.`,
  ].join('\n');
}

export async function runAuditor(input: AuditorInput, ctx: AgentCtx): Promise<{ output: AuditorOutput; degraded: boolean }> {
  if (input.mode === 'verdict') {
    const rules = input.rules.map((r) => `${r.id} ${r.pass ? 'PASS' : 'FAIL'}${r.conditional ? ' (conditional)' : ''}: ${r.detail}`).join('\n');
    const known = new Set(input.evidence.map((line) => Number(line.split(':')[0])).filter((n) => Number.isFinite(n)));
    const findings = input.findings.slice(0, 10).map((f) => `${f.kind}: ${f.detail.slice(0, 200)}`).join('\n') || '(none)';
    const shown = `${asData('facts', facts(input))}\n${asData('rules', rules)}\n${asData('code_verdict', `${input.codeVerdict.status.replace(/_/g, ' ')}${input.codeVerdict.conditions.length ? `; conditions: ${input.codeVerdict.conditions.join(' | ')}` : ''}`)}\n${asData('findings', findings)}\n${asData('evidence', input.evidence.slice(0, 40).join('\n'))}`;
    const run = await runAgent(
      { id: 'auditor', version: AUDITOR_VERSION, system: AUDITOR_VERDICT_SYSTEM, maxTokens: 1200, schema: ReviewSchema, prepare: dropNulls },
      shown,
      ctx,
      {
        check: (o) => grounded([o.summary, ...o.conditions, ...o.practices.map((p) => p.comment)].join(' '), shown),
        inputSummary: `Rule results, bound, probation statistics and ${input.evidence.length} ledger lines`,
        summarize: (o) => o.summary,
        fallback: () => templateReview(input),
      },
    );
    // Keep only citations that point at real ledger entries.
    const review: AuditorReview = {
      practices: run.output.practices.map((p) => ({ ...p, evidence: p.evidence.filter((n) => known.has(n)) })),
      conditions: run.output.conditions,
      summary: run.output.summary,
    };
    return { output: { review }, degraded: run.degraded };
  }

  const diffNote = input.findings.length ? `Findings acted on between badge versions: ${input.findings.slice(0, 6).map((f) => f.detail.slice(0, 140)).join(' | ')}` : 'No findings required a change.';
  const shown = `${asData('facts', facts(input))}\n${asData('changes', diffNote)}\n${asData('verdict', input.codeVerdict.status.replace(/_/g, ' '))}`;
  const run = await runAgent(
    { id: 'auditor', version: AUDITOR_VERSION, system: AUDITOR_CHARTER_SYSTEM, maxTokens: 1000, schema: NarrativeSchema, prepare: dropNulls },
    shown,
    ctx,
    {
      check: (o) => grounded([o.purpose, o.probation, o.risk, ...o.limitations].join(' '), shown),
      inputSummary: 'Badge facts and probation statistics, for the charter narrative',
      summarize: (o) => o.purpose,
      fallback: () => templateNarrative(input),
    },
  );
  const { confidence: _c, ...narrative } = run.output as CharterNarrative & { confidence?: string };
  void _c;
  return { output: { narrative }, degraded: run.degraded };
}
