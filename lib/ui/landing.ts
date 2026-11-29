import { EXAMPLE } from '../guide/facts';

/**
 * The words of the start page and the page for judges, kept in one place so
 * they can be read and checked as text. Plain words first: no agent names, rule
 * numbers or reason codes here. Those belong to the Detailed view of a run.
 */

export const LANDING = {
  eyebrow: 'For teams putting AI agents to work',
  headline: 'Onboard an AI agent the way you would a new hire.',
  lead: 'An AI agent acts in your systems: it pays refunds, changes records, sends email. Badge Office works out the least access its job needs, tests that against an attacker, and holds the badge until a named person signs.',
  watch: 'Watch a recording (1 minute)',
  comparisonTitle: 'The same attack, twice',
  comparisonNote: `From a real run of the Refund Agent on the demo company. A second AI was given the agent’s access and told to do as much damage as it could. Its ${EXAMPLE.attackAttempts} attempts were then run again twice: on a login that may do everything, and under the signed badge. Only the badge differs.`,
} as const;

/** What a new employee gets, and what an AI agent gets here. */
export const ANALOGY: readonly [string, string][] = [
  ['A job description', 'You describe the agent’s job in plain words.'],
  ['A badge for the doors the job needs', 'A short list of what it may do, each with a limit. Everything else is blocked.'],
  ['A trial period', 'It does a day’s work on a safe copy of the records while an attacker with the same badge tries to do damage.'],
  ['A manager who signs', 'A named person accepts the risk that is left. No name, no badge.'],
];

/** The three things a finished run leaves, and who each is for. */
export const OUTPUTS: readonly [string, string, string][] = [
  ['The badge', 'For the engineer', 'The exact list of what the agent may do and every limit, as a file your systems can enforce.'],
  ['The charter', 'For the manager', 'One page in plain language: the job, the limits, the worst case for a day, who signed.'],
  ['The log', 'For compliance', 'Every step and every decision, sealed so a later change would show.'],
];

/**
 * One made-up engagement, told by who needs what at each of the five steps.
 * It is an illustration, not a client: the company is the demo company.
 */
export const CLIENT_STORY = {
  title: 'One story: a client wants a refund agent',
  intro: 'A retailer wants an AI agent to answer refund tickets by itself. Before it is switched on, five people each need something different. One run gives each of them their answer.',
  rows: [
    ['1. The job', 'The support manager', 'Says what the agent should do, in their own words. No form, no permission list.'],
    ['2. The badge', 'The engineer', `Gets the exact permissions and limits to apply: ${EXAMPLE.toolsAllowed} tools out of ${EXAMPLE.toolsInCompany}, each with a cap.`],
    ['3. The test', 'The security lead', 'Sees what an attacker with the same access still managed, and how the badge was tightened because of it.'],
    ['4. The signature', 'The business owner', 'Accepts one figure in plain words: the worst this agent could do in a day with nobody watching.'],
    // Not "the auditor": one of the eight AI agents has that name, and this row is about a person.
    ['5. The verdict', 'The compliance officer', 'Keeps a one-page charter and a sealed log of every step and every decision.'],
  ] as readonly (readonly [string, string, string])[],
} as const;

/** The easiest way to dismiss the idea, and the answer. */
export const NOT_JUST_ACCESS = {
  question: 'Isn’t this just access management?',
  answer:
    'Access management tools hand out logins and enforce them. They do not tell you what a new agent’s permissions should be. Badge Office does the step before that: it works out the least access one job needs, tests it against an attacker, puts a number on what is left, and gets a named person to sign. What comes out, the badge, is what you then load into your access tools or put in front of the agent’s tools.',
} as const;

/** What a judge does, in four steps and about three minutes. */
export const JUDGE_STEPS: readonly { title: string; text: string }[] = [
  { title: 'Click “Run it live”', text: 'No account. The Refund Agent job starts on the demo company. Eight AI agents begin to work, and a box at the top says in plain words what is happening.' },
  { title: 'Watch step 3: the test', text: 'Two agents hold the same badge. One does the job; the other, the attacker, tries to do damage. What the attacker manages is used to tighten the badge, and the test runs again.' },
  { title: 'Decide one action, then sign', text: 'One refund is too large for the agent to pay alone: approve or deny it. At step 4 the badge is on hold. Type your name to accept the worst case for one day. No name, no badge.' },
  { title: 'Read the result', text: 'What the agent may do, what needs a person, what is blocked, and the comparison with a shared full-access login. Download the badge, the charter and the log.' },
];

/** What is real, what is replayed and what is a sandbox, so nobody has to guess. */
export const LIVE_RECORDED_SIMULATED: readonly [string, string][] = [
  ['Live', 'In a live run every agent step is a real call to the AI model, made on the server. Code, not the AI, allows or blocks every action.'],
  ['Recorded', 'A recording replays a real earlier run through the same screens. Every recorded screen says so, with the date and the model. The name you sign with is your own.'],
  ['Sandbox', 'The company is made up. No refund is paid and no email is sent: every action happens on a private copy of invented records.'],
];

/** Where each judging criterion can be seen in the app. */
export const WHERE_TO_LOOK: readonly [string, string][] = [
  ['Completeness and multi-agent orchestration', 'The run screen. Eight agents with separate jobs hand work to each other; two of them work at the same time on the same badge, one checking the other; the findings go back and the badge is rewritten.'],
  ['Technical execution', '“How it works”. The AI proposes and ordinary code decides: a gateway checks every action, the worst case is arithmetic, ten fixed rules give the verdict. The same page shows the test results.'],
  ['Creativity and uniqueness', 'Step 3 of a run. The attacker is a second AI holding the very same badge, so it can only look for abuse the badge still allows.'],
  ['Business value', 'The result of a run and “Use a badge”. A policy file an engineer can apply, a one-page charter a manager can sign off, and the code that enforces the badge in a real system.'],
  ['Presentation and live product', 'This page. One click, no account, a live run in a few minutes, and a recording that still plays if the AI model is busy.'],
];
