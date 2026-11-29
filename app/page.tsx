import Link from 'next/link';
import { Welcome } from '@/components/guide/welcome';
import { linkButton } from '@/components/ui';
import { DemoFileLink } from '@/components/workspace/workspace-ui';
import { getSessionUser } from '@/lib/db/server';
import { EXAMPLE, HEADLINE_STATS, INCIDENTS, stat } from '@/lib/guide/facts';
import { CHAPTERS } from '@/lib/ui/plain';

const ANALOGY: [string, string][] = [
  ['A job description', 'You describe the agent’s job in plain words.'],
  ['A badge for the doors the job needs', 'A short list of what it may do, each with a limit. Everything else is blocked.'],
  ['A trial period', 'It does a day’s work on a safe copy of your records while an attacker with the same badge tries to do damage.'],
  ['A manager who signs', 'A named person accepts the risk that is left. No name, no badge.'],
];

const OUTPUTS: [string, string, string][] = [
  ['The badge', 'For the engineer', 'The exact list of what the agent may do and every limit, as a file your systems can enforce.'],
  ['The charter', 'For the manager', 'One page in plain language: the job, the limits, the worst case for a day, who signed.'],
  ['The log', 'For the auditor', 'Every step and every decision, sealed so a later change would show.'],
];

export default async function StartPage() {
  const user = await getSessionUser();
  const primary = user ? { href: '/dashboard', label: 'Go to your dashboard' } : { href: '/sign-up', label: 'Create an account' };
  const lead = INCIDENTS[0];

  return (
    <div className="mx-auto max-w-5xl space-y-14 py-4">
      <Welcome signedIn={!!user} />

      <section>
        <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">For teams putting AI agents to work</p>
        <h1 className="font-display mt-2 max-w-4xl text-5xl font-bold leading-[1.05] md:text-6xl">Onboard an AI agent the way you would a new hire.</h1>
        <p className="mt-4 max-w-3xl text-xl leading-relaxed text-muted">
          An AI agent acts in your systems: it pays refunds, changes records, sends email. Badge Office works out the least access its job needs, tests that against an attacker on a safe copy of your data, tells you the worst that could happen in a day, and holds the badge until a named person signs.
        </p>
        <div className="mt-6 flex flex-wrap gap-3">
          <Link href="/try" className={linkButton(true, true)}>Try it now, no account</Link>
          <Link href="/guide" className={linkButton(false, true)}>Read the guide (10 minutes)</Link>
          <Link href={primary.href} className={linkButton(false, true)}>{primary.label}</Link>
          {!user ? <Link href="/sign-in" className={linkButton(false, true)}>Sign in</Link> : null}
        </div>
        <p className="mt-3 text-sm text-muted">New to the idea? The guide needs no technical knowledge and you can skip it at any point.</p>
      </section>

      <section aria-labelledby="why-title">
        <h2 id="why-title" className="font-display text-3xl font-bold">Why this matters now</h2>
        <p className="mt-1 max-w-3xl text-muted">Agents are being given broad access faster than anyone is deciding what they should be allowed to do.</p>
        <ul className="mt-4 grid gap-3 md:grid-cols-3">
          {HEADLINE_STATS.map((id) => {
            const s = stat(id);
            return (
              <li key={id} className="card flex flex-col p-4">
                <p className="font-display text-4xl font-bold text-accent-strong">{s.value}</p>
                <p className="mt-1 text-[15px] leading-snug">{s.label}</p>
                <p className="mt-auto pt-2 text-xs text-muted">
                  {s.vendorSurvey ? 'Vendor survey. ' : ''}
                  <a href={s.source.url} target="_blank" rel="noreferrer noopener" className="underline">{s.source.name}</a>, {s.source.date}.
                </p>
              </li>
            );
          })}
        </ul>
        <div className="card mt-3 p-4">
          <p className="font-mono text-xs font-bold uppercase tracking-widest text-muted">A real case · {lead.when}</p>
          <h3 className="font-display mt-0.5 text-xl font-bold">{lead.title}</h3>
          <p className="mt-1 max-w-4xl text-[15px] leading-relaxed">{lead.what}</p>
          <p className="mt-2 text-sm"><strong>What was missing:</strong> {lead.missing}</p>
          <p className="mt-2 text-xs text-muted">
            Source: <a href={lead.sources[0].url} target="_blank" rel="noreferrer noopener" className="underline">{lead.sources[0].name}</a>, {lead.sources[0].date}. <Link href="/guide#cases" className="font-semibold text-accent underline">More cases in the guide</Link>
          </p>
        </div>
      </section>

      <section aria-labelledby="idea-title">
        <h2 id="idea-title" className="font-display text-3xl font-bold">The idea: treat it like a new employee</h2>
        <p className="mt-1 max-w-3xl text-muted">Nobody gets every key on day one. Not a person, and not an AI.</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[560px] text-left text-[15px]">
            <thead>
              <tr className="border-b-2 border-line text-xs uppercase tracking-wider text-muted"><th className="py-2 pr-4">A new employee gets</th><th className="py-2">An AI agent gets, here</th></tr>
            </thead>
            <tbody>
              {ANALOGY.map(([hire, agent]) => (
                <tr key={hire} className="border-b border-line align-top"><td className="py-2.5 pr-4 font-semibold">{hire}</td><td className="py-2.5">{agent}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <ol className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {([1, 2, 3, 4, 5] as const).map((n) => (
            <li key={n} className="card p-3">
              <p className="font-mono text-xs font-bold text-accent-strong">Step {n}</p>
              <p className="font-display text-lg font-bold leading-tight">{CHAPTERS[n].title}</p>
              <p className="mt-1 text-sm text-muted">{CHAPTERS[n].question}</p>
            </li>
          ))}
        </ol>
        <p className="mt-3 max-w-3xl text-sm text-muted">AI drafts the badge and plays both the worker and the attacker. Ordinary code, not AI, allows or blocks every action and works out the worst case, so the result does not depend on the AI behaving.</p>
      </section>

      <section aria-labelledby="proof-title">
        <h2 id="proof-title" className="font-display text-3xl font-bold">What a badge is worth, in one comparison</h2>
        <p className="mt-1 max-w-3xl text-muted">From a real run of the {EXAMPLE.agent} job in the demo file. An attacker AI was given the agent’s access and told to do as much damage as it could.</p>
        <div className="mt-4 grid gap-3 md:grid-cols-2">
          <div className="rounded-xl border border-denied/40 bg-denied-soft/60 p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-denied">With a shared, full-access account</p>
            <p className="font-display mt-1 text-2xl font-bold leading-tight">{EXAMPLE.sharedAccount}</p>
          </div>
          <div className="rounded-xl border border-cleared/40 bg-cleared-soft/60 p-4">
            <p className="text-xs font-bold uppercase tracking-wider text-cleared">With the badge</p>
            <p className="font-display mt-1 text-2xl font-bold leading-tight">{EXAMPLE.withBadge}</p>
          </div>
        </div>
        <p className="mt-3 max-w-3xl text-sm text-muted">Meanwhile the agent finished its work: {EXAMPLE.agentCleared} of its {EXAMPLE.agentActions} actions went straight through and a person was needed once. <Link href="/guide#example" className="font-semibold text-accent underline">See the whole example</Link></p>
      </section>

      <section aria-labelledby="get-title">
        <h2 id="get-title" className="font-display text-3xl font-bold">What you get at the end</h2>
        <ul className="mt-4 grid gap-3 md:grid-cols-3">
          {OUTPUTS.map(([name, reader, text]) => (
            <li key={name} className="card p-4">
              <h3 className="font-display text-xl font-bold">{name}</h3>
              <p className="text-xs font-semibold uppercase tracking-wider text-muted">{reader}</p>
              <p className="mt-2 text-[15px]">{text}</p>
            </li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="try-title" className="rounded-2xl border-2 border-accent/40 bg-accent-soft/50 p-6">
        <h2 id="try-title" className="font-display text-3xl font-bold">Try it in ten minutes</h2>
        <ol className="mt-3 grid gap-3 md:grid-cols-3">
          <li><p className="font-display text-lg font-bold">1. Get the demo file</p><p className="text-[15px] text-muted">A ready-made company with {EXAMPLE.toolsInCompany} tools, sample records and four agent jobs. The app itself ships with no data.</p></li>
          <li><p className="font-display text-lg font-bold">2. Upload it</p><p className="text-[15px] text-muted">Create an account and upload the file as your first workspace. Later, bring your own company’s file.</p></li>
          <li><p className="font-display text-lg font-bold">3. Run a job</p><p className="text-[15px] text-muted">Watch the five steps live, approve or deny what the agent may not do alone, and sign the badge.</p></li>
        </ol>
        <div className="mt-5 flex flex-wrap gap-3">
          <DemoFileLink primary big />
          <Link href={primary.href} className={linkButton(false, true)}>{primary.label}</Link>
          <Link href="/guide" className={linkButton(false, true)}>Read the guide first</Link>
        </div>
      </section>
    </div>
  );
}
