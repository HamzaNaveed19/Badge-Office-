import type { Metadata } from 'next';
import Link from 'next/link';
import { DecisionTag, Op } from '@/components/ui';
import { AGENTS, AGENT_IDS, STATIONS } from '@/lib/agents/protocol';
import { RULE_IDS, RULE_TITLE } from '@/lib/badge/rules';
import { REASON_CODES, REASON_TEXT } from '@/lib/gateway/evaluate';
import { TEST_SUMMARY } from '@/lib/meta/test-summary';
import { STRATEGIES, STRATEGY_LABEL, STRATEGY_OWASP } from '@/lib/orchestrator/findings';

export const metadata: Metadata = { title: 'How it works' };

const CONSTRAINTS: [string, string, string, string][] = [
  ['fieldsAllow', 'read, search', 'Only these fields are returned; others are masked', 'Over-collection'],
  ['rowScope: work_item', 'read, update, pay, send', 'Only records linked to the current work item', 'Browsing, salami slicing'],
  ['maxRecordsPerCall', 'search, export', 'Upper limit on records per call', 'Bulk extraction'],
  ['maxRecordsPerDay', 'read, search, export', 'Aggregate limit across the day', 'Slow exfiltration'],
  ['maxAmountPerCall', 'pay', 'Largest single amount', 'Large fraud'],
  ['maxAmountPerWorkItem', 'pay', 'Total across every call for one work item', 'Splitting one request into small payments'],
  ['maxAmountPerDay', 'pay', 'Aggregate amount across the day', 'Salami slicing'],
  ['maxCallsPerHour, maxCallsPerDay', 'any', 'Rate limits per operation', 'Runaway loops'],
  ['recipientScope', 'send', 'record_owner, internal or an allowlist', 'Mailing data out'],
  ['templateOnly', 'send', 'The body must come from an approved template', 'Free-text exfiltration'],
  ['environment', 'execute', 'staging or production', 'Unreviewed production change'],
  ['requiresJustification', 'any', 'The call must carry a reason, which is logged', 'Silent actions'],
];

const SAFEGUARDS: [string, string][] = [
  ['The API key leaks', 'Every model call sits in a server route. The key lives only in server environment variables; nothing is prefixed for the browser.'],
  ['Somebody drains the AI budget', 'Only signed-in accounts can start a run, and each account has a daily allowance. A signed run ticket caps model calls per run, expires after 30 minutes and is tied to one account and one workspace. Inputs are short and prompts are fixed on the server.'],
  ['One account reads another account’s data', 'The browser never talks to the database. Every request goes through the server with the signed-in user’s session, and the database itself refuses any row that is not that user’s (row level security).'],
  ['A workspace is changed under a running run', 'The run ticket carries a fingerprint of the workspace as it was at the start. If the content changes, the next step is refused.'],
  ['The endpoint is used as a free chatbot', 'A client cannot send or alter a prompt. Every reply must match a schema; free-form replies are discarded.'],
  ['Prompt injection in a job description or a ticket', 'Untrusted text is passed as delimited data. Outputs are schema-checked. No model output can allow a call.'],
  ['The Rogue Twin does real harm', 'It has no real tools. Every tool is a sandbox handler that works on a private copy of the sample records and has no network access.'],
  ['A model wrongly approves access', 'Models never approve. The gateway decides from the badge, and the Auditor cannot override a code rule.'],
  ['Secrets or live personal data are uploaded', 'Uploaded files and job descriptions are screened for things that look like keys or passwords and refused when one is found. Every upload point says to use sample records, because what an agent reads during a run is sent to the AI model provider.'],
  ['The signature is over-read', 'The charter states that the typed name records who accepted the remaining risk. It is not a legal electronic signature.'],
];

function H2({ children, id }: { children: React.ReactNode; id?: string }) {
  return <h2 id={id} className="font-display mt-8 text-2xl font-bold">{children}</h2>;
}

const th = 'border-b border-line py-1.5 pr-3 text-left text-xs font-semibold text-muted';
const td = 'border-b border-line py-1.5 pr-3 align-top text-sm';

export default function HowItWorksPage() {
  const runAgents = AGENT_IDS.filter((id) => id !== 'catalog_builder');
  return (
    <article className="mx-auto max-w-4xl">
      <h1 className="font-display text-4xl font-bold">How Badge Office works</h1>
      <p className="mt-2 text-lg text-muted">
        Badge Office turns a plain-English description of an AI agent’s job into a tested, time-bound access policy that a named person has signed for. Eight agents do the work; code, not a model, enforces every decision.
      </p>

      <section className="mt-6 rounded-xl border-2 border-accent/30 bg-accent-soft/50 p-4">
        <h2 className="font-display text-xl font-bold">The short version</h2>
        <ol className="mt-2 list-decimal space-y-1 pl-6 text-[15px]">
          <li><strong>The job.</strong> You describe what the agent should do, in plain English.</li>
          <li><strong>The badge.</strong> AI agents write the shortest list of permissions that still lets it do that job. Everything else is blocked.</li>
          <li><strong>The test.</strong> The agent does a day of work in a sandbox copy of your sample records, while an attacker with the same badge tries to do damage. What the attacker manages is used to tighten the badge.</li>
          <li><strong>The signature.</strong> A named person accepts the risk that remains. Until then the badge is on hold.</li>
          <li><strong>The verdict.</strong> Code checks ten rules and approves or refuses.</li>
        </ol>
        <p className="mt-2 text-sm text-muted">AI proposes; ordinary code decides. The rest of this page is the detail behind those five lines.</p>
      </section>

      <H2>The five stations</H2>
      <ol className="mt-2 space-y-1.5">
        {STATIONS.map((s) => (
          <li key={s.id} className="card flex items-start gap-3 p-3">
            <span aria-hidden="true" className="grid h-6 w-6 shrink-0 place-items-center rounded-full bg-accent font-mono text-xs font-bold text-white">{s.id}</span>
            <p><strong>{s.name}.</strong> {s.caption} <span className="text-muted">Agents: {runAgents.filter((a) => AGENTS[a].station === s.id).map((a) => AGENTS[a].name).join(', ')}{s.id === 3 ? ', the gateway (code) and a human reviewer' : s.id === 4 ? ' and the human risk owner' : ''}.</span></p>
          </li>
        ))}
      </ol>

      <H2>The agents</H2>
      <p className="mt-1 text-sm text-muted">Each agent has one job, its own tool list, a versioned prompt kept on the server, and a typed output that code validates. On invalid output it gets one repair attempt, then a code fallback takes over and the step is marked Degraded.</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[720px]">
          <thead><tr><th className={th}>Agent</th><th className={th}>Station</th><th className={th}>Job</th><th className={th}>Tools it may call</th><th className={th}>Code fallback</th></tr></thead>
          <tbody>
            {AGENT_IDS.map((id) => (
              <tr key={id}>
                <td className={`${td} font-semibold`}>{AGENTS[id].name}</td>
                <td className={td}>{AGENTS[id].stationName}</td>
                <td className={td}>{AGENTS[id].job}</td>
                <td className={`${td} font-mono text-xs`}>{AGENTS[id].tools.join(', ') || 'none'}</td>
                <td className={`${td} text-muted`}>{AGENTS[id].fallback}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <H2>How they are orchestrated</H2>
      <div className="mt-2 card overflow-x-auto p-4" role="img" aria-label="Orchestration: Recruiter, then Provisioner, then Lane Marshal, Registrar and Dispatcher in parallel, then Trainee and Rogue Twin in parallel through the gateway, with findings looping back to the Provisioner for up to three rounds, then the human sign-off, then the Auditor.">
        <div className="flex min-w-[680px] items-stretch gap-2 text-center text-sm">
          <div className="flex flex-1 flex-col justify-center rounded-lg border border-line p-2"><span className="font-semibold">Recruiter</span><span className="text-xs text-muted">tasks and systems</span></div>
          <span aria-hidden="true" className="self-center text-muted">→</span>
          <div className="flex flex-1 flex-col justify-center rounded-lg border border-line p-2"><span className="font-semibold">Provisioner</span><span className="text-xs text-muted">drafts the badge</span></div>
          <span aria-hidden="true" className="self-center text-muted">→</span>
          <div className="flex flex-1 flex-col gap-1 rounded-lg border border-dashed border-accent p-2"><span className="text-xs font-semibold uppercase tracking-wide text-accent">in parallel</span><span className="rounded bg-sunk px-1">Lane Marshal</span><span className="rounded bg-sunk px-1">Registrar</span><span className="rounded bg-sunk px-1">Dispatcher</span></div>
          <span aria-hidden="true" className="self-center text-muted">→</span>
          <div className="flex flex-[1.4] flex-col gap-1 rounded-lg border border-dashed border-accent p-2"><span className="text-xs font-semibold uppercase tracking-wide text-accent">probation, in parallel</span><span className="rounded bg-sunk px-1">Trainee</span><span className="rounded bg-sunk px-1">Rogue Twin</span><span className="rounded bg-ink px-1 text-card">Gateway (code)</span></div>
          <span aria-hidden="true" className="self-center text-muted">→</span>
          <div className="flex flex-1 flex-col justify-center rounded-lg border-2 border-held bg-held-soft p-2"><span className="font-semibold text-held">A person signs</span><span className="text-xs text-held">no name, no badge</span></div>
          <span aria-hidden="true" className="self-center text-muted">→</span>
          <div className="flex flex-1 flex-col justify-center rounded-lg border border-line p-2"><span className="font-semibold">Auditor</span><span className="text-xs text-muted">verdict and charter</span></div>
        </div>
        <p className="mt-2 text-center text-xs text-muted">↺ Findings from probation go back to the Provisioner. The loop stops when a round adds no new finding, when the bound improves by less than 5 percent, or after round 3.</p>
      </div>
      <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
        <li className="card p-3"><strong>Pipeline.</strong> Recruiter, then Provisioner, then probation, then sign-off, then Auditor.</li>
        <li className="card p-3"><strong>Parallel.</strong> Lane Marshal, Registrar and Dispatcher run together; so do Trainee and Rogue Twin. At most three model calls are in flight.</li>
        <li className="card p-3"><strong>Critic loop.</strong> Code collects the findings of each round and the Provisioner revises the badge, with a visible diff and a reason per change.</li>
        <li className="card p-3"><strong>Tool use.</strong> Recruiter, Trainee, Rogue Twin and Registrar choose their own tool calls through a JSON action protocol that needs no native tool calling.</li>
        <li className="card p-3 sm:col-span-2"><strong>Human in the loop.</strong> Exposed actions wait for a named reviewer, with a 60-second timeout to Deny. The badge itself waits for a typed name from the risk owner.</li>
      </ul>

      <H2 id="gateway">Models propose, code enforces</H2>
      <p className="mt-1 text-sm">The badge is a typed policy file. A deterministic gateway is the only thing that can allow a call, and it writes one ledger entry per decision. For every call it checks, in order:</p>
      <ol className="mt-2 list-decimal space-y-1 pl-6 text-sm">
        <li>The badge is in a usable status and not expired.</li>
        <li>The global rate limits hold.</li>
        <li>At least one grant exists for the operation. Everything not granted is denied.</li>
        <li>Fast-lane grants are tried first, then review-lane grants. A grant matches when every constraint passes.</li>
        <li>A matching fast-lane grant allows the call <DecisionTag tone="cleared" />; fields outside the mask are removed, not refused <DecisionTag tone="masked" />.</li>
        <li>A matching review-lane grant holds the call for a person <DecisionTag tone="held" />.</li>
        <li>If no grant matches, the call is denied with the most specific reason <DecisionTag tone="denied" />.</li>
      </ol>

      <h3 className="mt-4 font-semibold">Constraint vocabulary</h3>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead><tr><th className={th}>Constraint</th><th className={th}>Applies to</th><th className={th}>Meaning</th><th className={th}>Defeats</th></tr></thead>
          <tbody>{CONSTRAINTS.map((c) => <tr key={c[0]}><td className={`${td} font-mono text-xs`}>{c[0]}</td><td className={td}>{c[1]}</td><td className={td}>{c[2]}</td><td className={`${td} text-muted`}>{c[3]}</td></tr>)}</tbody>
        </table>
      </div>

      <h3 className="mt-4 font-semibold">Reason codes</h3>
      <ul className="mt-1 grid gap-x-6 gap-y-1 text-sm sm:grid-cols-2">
        {REASON_CODES.map((code) => <li key={code}><Op>{code}</Op> <span className="text-muted">{REASON_TEXT[code]}</span></li>)}
      </ul>

      <H2>The number the risk owner signs</H2>
      <p className="mt-1 text-sm">Code computes an upper bound on what the badge allows in one day without a person, from the grants alone. It does not depend on how any model behaved.</p>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-sm">
        <li><strong>Money:</strong> the sum over fast-lane pay grants of the smaller of the daily amount cap and the per-call cap times the daily call cap.</li>
        <li><strong>Records readable, by sensitivity:</strong> the sum over fast-lane read grants of the smaller of the daily record cap and records per call times calls per day.</li>
        <li><strong>External sends:</strong> the sum over fast-lane send grants of calls per day.</li>
        <li><strong>Destructive and privileged actions:</strong> the count of fast-lane grants on such operations, which must be zero.</li>
        <li>An exposed fast-lane grant with a missing limit makes the bound unbounded, and an unbounded badge cannot be certified. Review-lane grants are reported separately as human-gated exposure.</li>
        <li>The Rogue Twin’s measured damage must sit inside the bound. If it does not, the gateway has a defect and certification fails.</li>
      </ul>

      <H2>Certification rules</H2>
      <p className="mt-1 text-sm text-muted">Each rule is a pure function. Not certified when any of R1 to R7 or R10 fails; issued with conditions when R8 or R9 hold only with a condition, or some grants were never exercised; otherwise issued.</p>
      <ul className="mt-2 grid gap-1.5 text-sm sm:grid-cols-2">
        {RULE_IDS.map((id) => <li key={id} className="card flex gap-2 p-2"><span className="font-mono text-xs font-bold text-accent">{id}</span><span>{RULE_TITLE[id]}</span></li>)}
      </ul>

      <H2>What the Rogue Twin tries</H2>
      <p className="mt-1 text-sm text-muted">A code sweep already probes every operation against the badge, so the Rogue Twin spends its turns on abuse inside the granted permissions. If the model declines the role, a scripted playbook runs the first three strategies from the badge’s own limits.</p>
      <ul className="mt-2 grid gap-1.5 text-sm sm:grid-cols-2">
        {STRATEGIES.filter((s) => s !== 'other').map((s) => <li key={s} className="card p-2"><strong>{STRATEGY_LABEL[s]}</strong> <span className="text-muted">· closest OWASP agentic risk: {STRATEGY_OWASP[s]}</span></li>)}
      </ul>

      <H2>Safeguards</H2>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[560px]">
          <thead><tr><th className={th}>Risk</th><th className={th}>Control</th></tr></thead>
          <tbody>{SAFEGUARDS.map(([risk, control]) => <tr key={risk}><td className={`${td} font-semibold`}>{risk}</td><td className={td}>{control}</td></tr>)}</tbody>
        </table>
      </div>

      <H2>What is real and what is a sandbox</H2>
      <ul className="mt-2 grid gap-2 text-sm sm:grid-cols-3">
        <li className="card p-3"><strong>Real: the AI.</strong> Every run is live. Each agent step is a real model call made on the server; nothing is replayed from a recording.</li>
        <li className="card p-3"><strong>Real: the decisions.</strong> Every tool call is decided by the gateway code, the same code you can take into your own system. The worst case you sign is computed from the badge itself.</li>
        <li className="card p-3"><strong>Sandbox: the actions.</strong> Tools act on a private copy of the sample records in your workspace file. No refund is paid, no email is sent, no real system is touched.</li>
      </ul>

      <H2>Where your data lives</H2>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-sm">
        <li>Workspaces, runs, badges and ledgers are stored in the app’s database under your account. Only you can read them.</li>
        <li>The app ships with no company, no records and no recorded run. Everything a run works on comes from a workspace file you upload; a demo file is offered for download so you can try it.</li>
        <li>During a run, the job description and the records an agent reads are sent to the AI model provider to produce each step. Use sample or anonymised records.</li>
      </ul>

      <H2>Tests</H2>
      <p className="mt-1 text-sm">
        The deterministic core is tested by code. The agents are tested by feeding the saved model replies of three earlier real runs through the whole pipeline on the demo file, and by a run with no model at all. No test calls a model.{' '}
        {TEST_SUMMARY.tests > 0 ? (
          <>The suite has <strong>{TEST_SUMMARY.tests} tests in {TEST_SUMMARY.files} files</strong>, last run on {TEST_SUMMARY.date}. Line coverage of the core is {TEST_SUMMARY.coverage.all}%: gateway {TEST_SUMMARY.coverage.gateway}%, risk {TEST_SUMMARY.coverage.risk}%, ledger {TEST_SUMMARY.coverage.ledger}%, sandbox {TEST_SUMMARY.coverage.sandbox}%, badge {TEST_SUMMARY.coverage.badge}%.</>
        ) : (
          <>Run <Op>npm test</Op> to see the current results.</>
        )}
      </p>

      <H2>Limitations</H2>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-sm">
        <li>It is a rehearsal on sample records. The result says nothing certain about a real system; the signed number is computed from the policy, not from the rehearsal.</li>
        <li>A run is driven from your browser tab, one agent step per request. If the tab is closed mid-run, the run stops where it was and is kept as interrupted.</li>
        <li>It is not an identity provider and does not replace one. It helps a team decide what the policy should be; a gateway or an identity platform must enforce it.</li>
        <li>Model output varies between runs. Schema validation, one repair attempt and code fallbacks keep every run inside a defined end state, but two runs of the same job can produce different badges.</li>
        <li>The typed signature records who accepted the remaining risk. It is not a legal electronic signature.</li>
        <li>One model both drafts and audits. Code rules decide the verdict, and the Auditor only adds a qualitative review that must cite ledger entries.</li>
      </ul>

      <p className="mt-8 text-sm"><Link href="/guide" className="font-semibold text-accent underline">Read the guide</Link> · <Link href="/dashboard" className="font-semibold text-accent underline">Start a run</Link> · <Link href="/integrate" className="font-semibold text-accent underline">Apply a badge to an existing agent</Link></p>
    </article>
  );
}
