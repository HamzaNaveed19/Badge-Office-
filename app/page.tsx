import Link from 'next/link';
import { LiveNote, RunDemoButton } from '@/components/try/run-demo-button';
import { linkButton } from '@/components/ui';
import { DemoFileLink } from '@/components/workspace/workspace-ui';
import { getSessionUser } from '@/lib/db/server';
import { EXAMPLE, HEADLINE_STATS, INCIDENTS, stat } from '@/lib/guide/facts';
import { ANALOGY, CLIENT_STORY, LANDING, NOT_JUST_ACCESS, OUTPUTS } from '@/lib/ui/landing';
import { CHAPTERS } from '@/lib/ui/plain';

/**
 * The start page. The first screen is the whole pitch: what it is, one click
 * to see it work with no account, and the one comparison worth remembering.
 * Everything a reader might want next is below it.
 */
export default async function StartPage() {
  const user = await getSessionUser();
  const lead = INCIDENTS[0];

  return (
    <div className="mx-auto max-w-5xl space-y-14 py-2">
      <section aria-labelledby="start-title">
        <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">{LANDING.eyebrow}</p>
        <h1 id="start-title" className="font-display mt-2 max-w-4xl text-4xl font-bold leading-[1.05] md:text-5xl">{LANDING.headline}</h1>
        <p className="mt-3 max-w-3xl text-lg leading-relaxed text-muted">{LANDING.lead}</p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <RunDemoButton />
          <Link href="/try?watch=refund-agent" className={linkButton(false, true)}>{LANDING.watch}</Link>
          <Link href="/how-it-works" className={linkButton(false, true)}>How it works</Link>
        </div>
        <p className="mt-2 text-sm text-muted">
          <LiveNote /> {user ? <Link href="/dashboard" className="font-semibold text-accent underline">Go to your dashboard</Link> : null}
        </p>

        <div className="mt-6" aria-labelledby="proof-title">
          <h2 id="proof-title" className="font-display text-xl font-bold">{LANDING.comparisonTitle}</h2>
          <div className="mt-2 grid gap-3 md:grid-cols-2">
            <div className="rounded-xl border border-denied/40 bg-denied-soft/60 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-denied">With one shared, full-access login</p>
              <p className="font-display mt-1 text-2xl font-bold leading-tight">{EXAMPLE.sharedAccount}</p>
            </div>
            <div className="rounded-xl border border-cleared/40 bg-cleared-soft/60 p-4">
              <p className="text-xs font-bold uppercase tracking-wider text-cleared">With the badge</p>
              <p className="font-display mt-1 text-2xl font-bold leading-tight">{EXAMPLE.withBadge}</p>
            </div>
          </div>
          <p className="mt-2 text-[15px]"><strong>Stopped by the badge:</strong> {EXAMPLE.stopped}.</p>
          <p className="mt-1 max-w-3xl text-sm text-muted">
            {LANDING.comparisonNote} Meanwhile the agent finished its work: {EXAMPLE.agentCleared} of its {EXAMPLE.agentActions} actions went straight through and a person was needed once. <Link href="/guide#example" className="font-semibold text-accent underline">See the whole example</Link>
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
        <p className="mt-3 max-w-3xl text-sm text-muted">Eight AI agents share the work: they draft the badge, do the job and play the attacker. Ordinary code, not AI, allows or blocks every action and works out the worst case, so the result does not depend on the AI behaving. <Link href="/how-it-works" className="font-semibold text-accent underline">How it works</Link></p>
      </section>

      <section aria-labelledby="story-title">
        <h2 id="story-title" className="font-display text-3xl font-bold">{CLIENT_STORY.title}</h2>
        <p className="mt-1 max-w-3xl text-muted">{CLIENT_STORY.intro}</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-[15px]">
            <thead>
              <tr className="border-b-2 border-line text-xs uppercase tracking-wider text-muted"><th className="py-2 pr-4">Step</th><th className="py-2 pr-4">Who needs it</th><th className="py-2">What they get</th></tr>
            </thead>
            <tbody>
              {CLIENT_STORY.rows.map(([step, who, what]) => (
                <tr key={step} className="border-b border-line align-top"><td className="whitespace-nowrap py-2.5 pr-4 font-mono text-xs text-accent-strong">{step}</td><td className="py-2.5 pr-4 font-semibold">{who}</td><td className="py-2.5">{what}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="mt-2 text-xs text-muted">An illustration on the made-up demo company. No real client or customer data is used anywhere in this app.</p>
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
        <p className="mt-3"><Link href="/integrate" className={linkButton()}>How to put a badge to work in a real system</Link></p>
        <div className="card mt-4 p-4">
          <h3 className="font-display text-xl font-bold">{NOT_JUST_ACCESS.question}</h3>
          <p className="mt-1 max-w-4xl text-[15px] leading-relaxed">{NOT_JUST_ACCESS.answer}</p>
        </div>
      </section>

      <section aria-labelledby="own-title" className="rounded-2xl border-2 border-accent/40 bg-accent-soft/50 p-6">
        <h2 id="own-title" className="font-display text-3xl font-bold">Your own company, when you are ready</h2>
        <p className="mt-1 max-w-3xl text-[15px]">The demo company needs no account. To rehearse an agent in your own company, create an account and upload one file that describes its systems, tools and people, with a few made-up sample records. The demo company is available as a file to copy from.</p>
        <div className="mt-4 flex flex-wrap gap-3">
          <RunDemoButton label="Try the demo first" />
          <Link href={user ? '/dashboard' : '/sign-up'} className={linkButton(false, true)}>{user ? 'Go to your dashboard' : 'Create an account'}</Link>
          <DemoFileLink big label="Download the demo company file" />
        </div>
        <p className="mt-3 text-sm text-muted">Judging the Agent-A-Thon? <Link href="/for-judges" className="font-semibold text-accent underline">The page for judges</Link> has the three-minute route.</p>
      </section>
    </div>
  );
}
