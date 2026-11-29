import { describe, expect, it } from 'vitest';
import { AGENTS, RUN_AGENTS } from '@/lib/agents/protocol';
import { RULE_IDS } from '@/lib/badge/rules';
import { REASON_CODES } from '@/lib/gateway/evaluate';
import { EXAMPLE } from '@/lib/guide/facts';
import { ANALOGY, CLIENT_STORY, JUDGE_STEPS, LANDING, LIVE_RECORDED_SIMULATED, NOT_JUST_ACCESS, OUTPUTS, WHERE_TO_LOOK } from '@/lib/ui/landing';
import { CHAPTERS } from '@/lib/ui/plain';

/**
 * The words of the start page and the page for judges. A first-time reader
 * has a few minutes, so the text must be short and free of the product's
 * inside vocabulary. That vocabulary belongs to the Detailed view of a run.
 */

const words = (text: string) => text.trim().split(/\s+/).length;

/** Words only someone who has read the specification would know. */
const JARGON = [
  ...RUN_AGENTS.map((id) => AGENTS[id].name),
  ...RULE_IDS,
  ...REASON_CODES,
  'ledger', 'station', 'grant', 'lane', 'probation', 'provisioning', 'gateway', 'residual', 'perimeter', 'sweep',
];
const jargonIn = (text: string) => JARGON.filter((term) => new RegExp(`\\b${term}\\b`, 'i').test(text));

describe('the first screen', () => {
  it('says what the product is in one headline and one short paragraph, in everyday words', () => {
    expect(words(LANDING.headline)).toBeLessThanOrEqual(12);
    expect(words(LANDING.lead)).toBeLessThanOrEqual(45);
    for (const text of [LANDING.eyebrow, LANDING.headline, LANDING.lead, LANDING.watch, LANDING.comparisonTitle, LANDING.comparisonNote]) {
      expect(jargonIn(text), text).toEqual([]);
    }
  });

  it('explains the idea with the new-hire comparison, in everyday words', () => {
    expect(ANALOGY).toHaveLength(4);
    for (const [hire, agent] of ANALOGY) {
      expect(words(agent)).toBeLessThanOrEqual(30);
      expect(jargonIn(`${hire} ${agent}`)).toEqual([]);
    }
    expect(OUTPUTS.map(([name]) => name)).toEqual(['The badge', 'The charter', 'The log']);
    expect(jargonIn(`${NOT_JUST_ACCESS.question} ${NOT_JUST_ACCESS.answer}`)).toEqual([]);
    expect(words(NOT_JUST_ACCESS.answer)).toBeLessThanOrEqual(90);
  });
});

describe('the client story', () => {
  it('follows the five steps of a run, in order, and names a different person for each', () => {
    expect(CLIENT_STORY.rows.map(([step]) => step)).toEqual(([1, 2, 3, 4, 5] as const).map((n) => `${n}. ${CHAPTERS[n].title}`));
    expect(new Set(CLIENT_STORY.rows.map(([, who]) => who)).size).toBe(5);
    for (const [, who, what] of CLIENT_STORY.rows) {
      expect(words(what)).toBeLessThanOrEqual(30);
      expect(jargonIn(`${who} ${what}`)).toEqual([]);
    }
  });

  it('uses the numbers of the worked example, so it cannot drift from it', () => {
    const badgeRow = CLIENT_STORY.rows[1][2];
    expect(badgeRow).toContain(`${EXAMPLE.toolsAllowed} tools out of ${EXAMPLE.toolsInCompany}`);
  });
});

describe('the page for judges', () => {
  it('gives the route in four short steps: start, watch the test, decide and sign, read the result', () => {
    expect(JUDGE_STEPS).toHaveLength(4);
    for (const step of JUDGE_STEPS) {
      expect(words(step.title)).toBeLessThanOrEqual(8);
      expect(words(step.text)).toBeLessThanOrEqual(55);
    }
    const all = JUDGE_STEPS.map((s) => `${s.title} ${s.text}`).join(' ');
    for (const must of ['No account', 'same badge', 'attacker', 'approve or deny', 'No name, no badge', 'shared full-access login']) expect(all).toContain(must);
  });

  it('says plainly what is live, what is recorded and what is a sandbox', () => {
    expect(LIVE_RECORDED_SIMULATED.map(([name]) => name)).toEqual(['Live', 'Recorded', 'Sandbox']);
    const [, recorded] = LIVE_RECORDED_SIMULATED[1];
    expect(recorded).toMatch(/Every recorded screen says so/);
    expect(LIVE_RECORDED_SIMULATED[2][1]).toMatch(/made up/);
  });

  it('points at where each of the five judging criteria shows', () => {
    const criteria = WHERE_TO_LOOK.map(([name]) => name);
    expect(criteria).toHaveLength(5);
    for (const key of ['Completeness', 'Technical execution', 'Creativity', 'Business value', 'Presentation']) expect(criteria.some((c) => c.startsWith(key))).toBe(true);
    for (const [, where] of WHERE_TO_LOOK) expect(words(where)).toBeLessThanOrEqual(50);
  });
});
