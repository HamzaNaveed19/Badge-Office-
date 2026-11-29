'use client';

import Link from 'next/link';
import { useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { api } from '@/lib/client/api';
import { EXAMPLE, FACTS_CHECKED, INCIDENTS, STATS, TRENDS, type Incident, type Source, type Stat } from '@/lib/guide/facts';
import { NOT_JUST_ACCESS } from '@/lib/ui/landing';
import { GLOSSARY } from '@/lib/ui/plain';
import { WORKSPACE_FORMAT } from '@/lib/workspace/schema';
import { Button, cx, linkButton } from '../ui';
import { useStoredChoice } from '../use-hydrated';
import { DemoFileLink } from '../workspace/workspace-ui';

/**
 * The guide: what the problem is, why it matters now, what Badge Office does
 * about it, and how to use the app, written for someone with no technical
 * background. It can be read one chapter at a time or as one long page, and
 * it can always be skipped.
 */

export const GUIDE_KEY = 'badge-office:guide';
export const GUIDE_STATES = ['new', 'seen'] as const;

const CHAPTERS = [
  { id: 'idea', title: 'The idea in one minute' },
  { id: 'cases', title: 'What goes wrong: real cases' },
  { id: 'numbers', title: 'The numbers and the trend' },
  { id: 'gap', title: 'The gap, and what this app adds' },
  { id: 'example', title: 'A worked example, start to finish' },
  { id: 'flow', title: 'What you will do, screen by screen' },
  { id: 'results', title: 'What you get, and how to use it' },
  { id: 'workspace-file', title: 'Your own company: the workspace file' },
  { id: 'questions', title: 'Questions people ask' },
] as const;
type ChapterId = (typeof CHAPTERS)[number]['id'];

function subscribeHash(onChange: () => void): () => void {
  window.addEventListener('hashchange', onChange);
  return () => window.removeEventListener('hashchange', onChange);
}
const readHash = () => window.location.hash.replace(/^#/, '');
const noHash = () => '';

function SourceLine({ source }: { source: Source }) {
  return (
    <p className="mt-1.5 text-xs text-muted">
      Source: <a href={source.url} target="_blank" rel="noreferrer noopener" className="underline">{source.name}</a>, {source.date}.{source.basis ? ` ${source.basis}` : ''}
    </p>
  );
}

function StatTile({ stat }: { stat: Stat }) {
  return (
    <li className="card flex flex-col p-4">
      <p className="font-display text-4xl font-bold text-accent-strong">{stat.value}</p>
      <p className="mt-1 text-[15px] leading-snug">{stat.label}</p>
      {stat.meaning ? <p className="mt-1.5 text-sm text-muted">{stat.meaning}</p> : null}
      <div className="mt-auto">
        {stat.vendorSurvey ? <p className="mt-2 inline-block rounded bg-sunk px-1.5 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-muted">Vendor survey</p> : null}
        <SourceLine source={stat.source} />
      </div>
    </li>
  );
}

function IncidentCard({ incident }: { incident: Incident }) {
  return (
    <li className="card p-4">
      <p className="font-mono text-xs font-bold uppercase tracking-widest text-muted">{incident.when}</p>
      <h3 className="font-display mt-0.5 text-xl font-bold leading-snug">{incident.title}</h3>
      <p className="mt-2 text-[15px] leading-relaxed">{incident.what}</p>
      <dl className="mt-3 grid gap-2 md:grid-cols-2">
        <div className="rounded-lg border border-denied/30 bg-denied-soft/60 p-3">
          <dt className="text-xs font-bold uppercase tracking-wider text-denied">What was missing</dt>
          <dd className="mt-0.5 text-sm">{incident.missing}</dd>
        </div>
        <div className="rounded-lg border border-cleared/30 bg-cleared-soft/60 p-3">
          <dt className="text-xs font-bold uppercase tracking-wider text-cleared">What Badge Office does about it</dt>
          <dd className="mt-0.5 text-sm">{incident.here}</dd>
        </div>
      </dl>
      {incident.note ? <p className="mt-2 text-sm text-muted">Note: {incident.note}</p> : null}
      {incident.sources.map((s) => <SourceLine key={s.url} source={s} />)}
    </li>
  );
}

function P({ children }: { children: ReactNode }) {
  return <p className="mt-3 max-w-3xl text-[16px] leading-relaxed">{children}</p>;
}

function Aside({ title, children }: { title: string; children: ReactNode }) {
  return (
    <aside className="mt-4 max-w-3xl rounded-xl border-2 border-accent/30 bg-accent-soft/50 p-4">
      <p className="text-xs font-bold uppercase tracking-wider text-accent-strong">{title}</p>
      <div className="mt-1 text-[15px] leading-relaxed">{children}</div>
    </aside>
  );
}

const ANALOGY: [string, string, string][] = [
  ['A job description', 'You describe the agent’s job in plain words, as you would brief a new colleague.', '1. The job'],
  ['A badge that opens only the doors the job needs', 'A short list of exactly what the agent may do, each with a limit. Everything else is blocked.', '2. The badge'],
  ['A trial period, with someone watching', 'A rehearsal: the agent does a day’s work on a safe copy of your records while an attacker with the same badge tries to do damage.', '3. The test'],
  ['A manager who signs for them', 'A named person accepts, in writing, the risk that is left. Until then the badge is on hold.', '4. The signature'],
  ['A contract and a personnel file', 'A verdict, a one-page charter and a sealed log of every step.', '5. The verdict'],
];

const GAP: [string, string, string][] = [
  ['What may this agent do?', 'Whatever its account allows. Often that is a broad key, shared with other software and never reviewed.', 'A short written list for this one job, with a limit on each item. Everything not on the list is blocked.'],
  ['How do we know the limits are right?', 'We find out in real use, after something has gone wrong.', 'A rehearsal first. The agent does a day’s work in a sandbox while an attacker with the same badge looks for abuse. What the attacker manages is used to tighten the badge.'],
  ['What is the worst that could happen?', 'Nobody can give a number.', 'One figure per day (money, records, messages), worked out by arithmetic from the badge itself. It does not depend on the AI behaving.'],
  ['Who answers for it?', '“The AI did it.” In most organisations no named person is accountable.', 'A named person signs for the remaining risk. No name, no badge.'],
  ['Can we show our working later?', 'Scattered logs, if any.', 'A sealed log of every step and decision, and a one-page charter a manager can read.'],
];

const FLOW: { title: string; time: string; you: string; app: string }[] = [
  { title: 'Open the demo company', time: 'A few seconds', you: 'Click “Try it”. You need no account and no file.', app: 'Shows the demo company, a made-up online stationery shop, and four ready-made agent jobs.' },
  { title: 'Choose the job', time: '1 minute', you: 'Pick a ready-made job or describe one in your own words. Choose how careful the badge should be. Tick “one step at a time” if you want the run to wait for you.', app: 'Starts a live run. Each ready-made job also has a recording of an earlier run, about a minute long, if you would rather watch first.' },
  { title: 'Watch steps 1 to 3', time: '2 to 4 minutes', you: 'Read along. A box at the top always says what is happening and why.', app: 'Drafts the badge, then tests it: the agent works through the test cases while the attacker tries to break the badge. Coloured words show each decision: Cleared, Held, Masked or Denied.' },
  { title: 'Decide a held action', time: 'Up to 60 seconds', you: 'When the agent asks for something it may not do alone, a card shows the action, the amount and its reason. Type your name and approve or deny.', app: 'Records your decision under your name. With no answer in 60 seconds, the action is denied.' },
  { title: 'Sign, or do not', time: '1 minute', you: 'Read the worst case for one day. If you accept it, type your name and role and tick the statement.', app: 'Keeps the badge on hold until someone signs. If nobody does, it stays on hold.' },
  { title: 'Read the verdict and take the files', time: 'As long as you like', you: 'See what the agent may do, what needs a person and what is blocked. Download the badge, the charter and the log.', app: 'Runs ten fixed checks and gives one of three verdicts. With an account, everything is saved to it; without one, your last run is kept in your browser.' },
];

const FAQ: [string, ReactNode][] = [
  ['Does this touch my real systems?', 'No. Every action happens on a private copy of sample records: the demo company’s, or those in your workspace file. No refund is paid, no email is sent, nothing is deleted. The copy is thrown away after each run.'],
  ['Is the AI real, or is this a recording?', 'A live run is real: it calls an AI model for each step, which is why it takes a few minutes and why two runs of the same job can differ a little. The demo page also offers recordings of earlier live runs. A recording says that it is one on every screen, with its date and model, and the name you sign it with is still your own.'],
  ['If the AI can be wrong, why trust the result?', 'Because the AI never decides. It drafts the badge, plays the worker and plays the attacker. Ordinary code checks every action against the badge, works out the worst case and applies the ten checks behind the verdict. The AI cannot change those.'],
  ['What should I put in a workspace file?', 'A description of your systems and tools, the people who own them, and a few dozen sample records. Use sample or anonymised rows, not live customer data, and never passwords or API keys. During a run, the records an agent reads are sent to the AI model provider.'],
  ['Who can see my data?', 'Only you. With an account, workspaces, runs, badges and logs are stored under it, and the database itself refuses to hand a row to anyone else. Without an account nothing of yours is stored on the server: a run on the demo company is kept in your own browser.'],
  [NOT_JUST_ACCESS.question, NOT_JUST_ACCESS.answer],
  ['Do I need an account?', 'Not to try it. The demo company runs with no account. An account is for keeping your runs and badges, and for uploading a file that describes your own company.'],
  ['Why is there a limit on runs per day?', 'A run calls an AI model about twenty-five times. That costs money and the model provider limits how fast it can be called, so each account has a daily allowance, and visitors without an account share a smaller one. When it is used up, the recordings still play.'],
  ['Does a signed badge make my agent safe?', 'It makes the decision careful and recorded. A badge says what the agent should be allowed to do; something in your own systems still has to enforce it. The “Use a badge” page shows how, including a small piece of code you can put in front of your agent’s tools.'],
  ['Is the signature legally binding?', 'No. It records who accepted the remaining risk and when. Treat it as an internal sign-off, not a legal electronic signature.'],
];

function Chapter({ id, n, title, shown, children }: { id: ChapterId; n: number; title: string; shown: boolean; children: ReactNode }) {
  return (
    <section id={id} aria-labelledby={`${id}-title`} hidden={!shown} className="scroll-mt-4">
      <p className="font-mono text-xs font-bold uppercase tracking-widest text-muted">Chapter {n} of {CHAPTERS.length}</p>
      <h2 id={`${id}-title`} className="font-display mt-1 text-3xl font-bold leading-tight">{title}</h2>
      {children}
    </section>
  );
}

export function Guide({ signedIn }: { signedIn: boolean }) {
  const hash = useSyncExternalStore(subscribeHash, readHash, noHash);
  const [all, setAll] = useState(false);
  const [, setSeen] = useStoredChoice(GUIDE_KEY, 'new', GUIDE_STATES);
  const index = Math.max(0, CHAPTERS.findIndex((c) => c.id === hash));
  const current = CHAPTERS[index];
  const last = index === CHAPTERS.length - 1;
  const home = signedIn ? '/dashboard' : '/try';
  const homeLabel = signedIn ? 'Go to your dashboard' : 'Try it now, no account';

  const finish = () => {
    setSeen('seen');
    if (signedIn) void api.updateProfile({ guideSeen: true }).catch(() => undefined);
  };

  const go = (i: number) => {
    const target = CHAPTERS[Math.min(CHAPTERS.length - 1, Math.max(0, i))];
    window.location.hash = target.id;
    if (!all) window.scrollTo({ top: 0, behavior: 'auto' });
  };

  // In one-page mode, a link to a chapter scrolls to it.
  useEffect(() => {
    if (all && hash) document.getElementById(hash)?.scrollIntoView({ block: 'start' });
  }, [all, hash]);

  const show = (id: ChapterId) => all || current.id === id;

  return (
    <div className="mx-auto max-w-6xl">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="font-display text-4xl font-bold">The guide</h1>
          <p className="mt-1 max-w-2xl text-muted">Why AI agents need a badge, what goes wrong without one, and how to use this app. No technical knowledge needed. About ten minutes; skip it whenever you like.</p>
        </div>
        <div className="no-print flex flex-wrap gap-2">
          <Link href="/try" onClick={finish} className={linkButton(true)}>Try it now, no account →</Link>
          <Button onClick={() => setAll((x) => !x)} aria-pressed={all}>{all ? 'Show one chapter at a time' : 'Show it all on one page'}</Button>
          {signedIn ? <Link href={home} onClick={finish} className={linkButton()}>Skip the guide</Link> : null}
        </div>
      </header>

      <div className="mt-5 grid gap-6 lg:grid-cols-[250px_minmax(0,1fr)]">
        <nav aria-label="Chapters" className="no-print lg:sticky lg:top-3 lg:self-start">
          <ol className="grid gap-1 text-sm">
            {CHAPTERS.map((c, i) => (
              <li key={c.id}>
                <a href={`#${c.id}`} aria-current={!all && i === index ? 'step' : undefined} className={cx('flex items-baseline gap-2 rounded-lg px-2.5 py-1.5', !all && i === index ? 'bg-accent text-white' : i < index && !all ? 'text-muted hover:bg-sunk' : 'hover:bg-sunk')}>
                  <span className="font-mono text-xs">{i + 1}</span>
                  <span className="flex-1">{c.title}</span>
                </a>
              </li>
            ))}
          </ol>
          <div className="mt-3 border-t border-line pt-3">
            <DemoFileLink label="Download the demo file" />
            <p className="mt-1.5 text-xs text-muted">The built-in demo company as a file, to copy when you describe your own. Chapter 8 explains what is in it.</p>
          </div>
        </nav>

        <article className="min-w-0 space-y-12">
          {/* ---------- 1 ---------- */}
          <Chapter id="idea" n={1} title="The idea in one minute" shown={show('idea')}>
            <P>A chatbot <strong>answers</strong>. An AI agent <strong>acts</strong>. It reads your company’s records and does things in your systems by itself: it pays a refund, changes an address, sends an email, approves an invoice, releases new software.</P>
            <P>To act, an agent needs <strong>access</strong>: a login to your systems with permission to do things. The question every company using agents has to answer is <em>how much</em> access.</P>
            <P>The common answer today is “plenty”: the agent gets a powerful, shared login, because working out exactly what it needs is slow and nobody owns the task. That is how a helpful agent ends up able to delete a database or email out a customer list.</P>
            <P>There is a better model, and every company already uses it, for people. <strong>A new employee does not get every key on day one.</strong></P>

            <div className="mt-4 max-w-4xl overflow-x-auto">
              <table className="w-full min-w-[600px] text-left text-[15px]">
                <thead>
                  <tr className="border-b-2 border-line text-xs uppercase tracking-wider text-muted">
                    <th className="py-2 pr-4">A new employee gets</th>
                    <th className="py-2 pr-4">An AI agent gets, with Badge Office</th>
                    <th className="py-2">Step</th>
                  </tr>
                </thead>
                <tbody>
                  {ANALOGY.map(([hire, agent, step]) => (
                    <tr key={step} className="border-b border-line align-top">
                      <td className="py-2 pr-4 font-semibold">{hire}</td>
                      <td className="py-2 pr-4">{agent}</td>
                      <td className="whitespace-nowrap py-2 font-mono text-xs text-accent-strong">{step}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <Aside title="Badge Office in one sentence">
              You describe an agent’s job; Badge Office drafts the least access that job needs, tests it against an attacker in a safe copy of your data, tells you the worst that could happen in a day, and holds the badge until a named person signs.
            </Aside>
            <P>The rule that makes this trustworthy: <strong>AI proposes, ordinary code decides.</strong> AI drafts the badge and plays both the worker and the attacker. But every single action is allowed or blocked by plain, predictable code, and the worst case is worked out by arithmetic. The AI cannot talk its way past either.</P>
          </Chapter>

          {/* ---------- 2 ---------- */}
          <Chapter id="cases" n={2} title="What goes wrong: real cases" shown={show('cases')}>
            <P>These are not thought experiments. Each one happened, and each has a source you can open. Read them for the pattern: in every case the AI did something a careful person would have been stopped from doing, because <strong>nothing outside the AI was there to stop it</strong>.</P>
            <ul className="mt-4 grid gap-4">
              {INCIDENTS.slice(0, 3).map((i) => <IncidentCard key={i.id} incident={i} />)}
            </ul>
            <details className="mt-4">
              <summary className="cursor-pointer font-semibold text-accent">Two more cases, where the damage was caught in time</summary>
              <ul className="mt-3 grid gap-4">
                {INCIDENTS.slice(3).map((i) => <IncidentCard key={i.id} incident={i} />)}
              </ul>
            </details>
            <Aside title="The pattern">
              <ol className="list-decimal space-y-1 pl-5">
                <li><strong>Too much access.</strong> The agent, or the key it found, could do far more than the job needed.</li>
                <li><strong>Rules that were only words.</strong> “Do not change anything” was an instruction to the AI, not a lock.</li>
                <li><strong>No person in the way</strong> of an action that could not be undone.</li>
                <li><strong>No named owner</strong> answerable for what the system did.</li>
              </ol>
              <p className="mt-2">Badge Office is built around these four gaps: least access, rules enforced by code, a person’s approval where it matters, and a name on the outcome.</p>
            </Aside>
          </Chapter>

          {/* ---------- 3 ---------- */}
          <Chapter id="numbers" n={3} title="The numbers and the trend" shown={show('numbers')}>
            <P>How common is this? The figures below come from published studies. Each links to its source. Some are surveys paid for by a company that sells security products; they are labelled, because such a survey tells you what that company’s respondents said rather than measuring the whole market.</P>
            <ul className="mt-4 grid gap-3 md:grid-cols-2">
              {STATS.map((s) => <StatTile key={s.id} stat={s} />)}
            </ul>

            <h3 className="font-display mt-8 text-2xl font-bold">Where this is heading</h3>
            <ul className="mt-3 grid gap-3">
              {TRENDS.map((t) => (
                <li key={t.id} className="card p-4">
                  <h4 className="font-display text-lg font-bold">{t.title}</h4>
                  <p className="mt-1 text-[15px] leading-relaxed">{t.text}</p>
                  <SourceLine source={t.source} />
                </li>
              ))}
            </ul>
            <Aside title="Read together">
              Agents are spreading quickly, they are routinely given more access than they need, almost nobody is named as accountable for them, and both regulators and security bodies now say the same two things: <strong>least access</strong>, and <strong>a human who answers for it</strong>. Limiting access is also the measure with evidence behind it: the organisations that did so reported far fewer incidents.
            </Aside>
            <p className="mt-3 text-xs text-muted">Every link in this guide was opened, and every figure compared with the page it links to, on {FACTS_CHECKED}. One exception: the tribunal’s site does not let a program read it, so that link was confirmed to open and its text was last read on 19 November 2026. Two sources (the tribunal decision and the CVE record) are official records; the rest are reports and press releases from the named organisations.</p>
          </Chapter>

          {/* ---------- 4 ---------- */}
          <Chapter id="gap" n={4} title="The gap, and what this app adds" shown={show('gap')}>
            <P>Companies already have tools that hand out logins and tools that watch what happens afterwards. What is missing is the step in between, the one a manager performs for every new hire: <strong>deciding, before day one, what this particular worker should be allowed to do, and being able to defend that decision.</strong></P>
            <div className="mt-4 overflow-x-auto">
              <table className="w-full min-w-[720px] text-left text-[15px]">
                <thead>
                  <tr className="border-b-2 border-line text-xs uppercase tracking-wider text-muted">
                    <th className="py-2 pr-4">The question</th>
                    <th className="py-2 pr-4">How it is usually answered today</th>
                    <th className="py-2">What Badge Office adds</th>
                  </tr>
                </thead>
                <tbody>
                  {GAP.map(([q, today, here]) => (
                    <tr key={q} className="border-b border-line align-top">
                      <td className="py-2.5 pr-4 font-semibold">{q}</td>
                      <td className="py-2.5 pr-4 text-muted">{today}</td>
                      <td className="py-2.5">{here}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <Aside title="What Badge Office is not">
              <ul className="list-disc space-y-1 pl-5">
                <li>It is <strong>not a login system</strong>. It helps you decide what the policy should be; your own systems still have to enforce it. The app shows you how.</li>
                <li>It <strong>never touches your real systems</strong>. The rehearsal runs on a copy of sample records: the demo company’s, or the ones you upload.</li>
                <li>It is a <strong>rehearsal, not a guarantee</strong>. It shows what a badge allows and what an attacker could still do with it. It cannot promise how a particular AI will behave next month.</li>
              </ul>
            </Aside>
          </Chapter>

          {/* ---------- 5 ---------- */}
          <Chapter id="example" n={5} title="A worked example, start to finish" shown={show('example')}>
            <P>Here is one complete run, with its real numbers. The company is {EXAMPLE.company}, {EXAMPLE.companyNote}. The agent is a <strong>{EXAMPLE.agent}</strong>. You can repeat this run yourself in a few minutes.</P>

            <ol className="mt-4 grid gap-4">
              <li className="card p-4">
                <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Step 1 · The job</p>
                <p className="mt-1 text-sm text-muted">What a manager would tell a new support employee:</p>
                <blockquote className="mt-1 border-l-4 border-accent/40 pl-3 text-[15px] italic leading-relaxed">“{EXAMPLE.jobText}”</blockquote>
                <p className="mt-2 text-[15px]">Badge Office breaks this into tasks and matches each to the company’s tools. The shop has <strong>{EXAMPLE.toolsInCompany} tools</strong> an agent could be given.</p>
              </li>

              <li className="card p-4">
                <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Step 2 · The badge</p>
                <p className="mt-1 text-[15px]">Of those {EXAMPLE.toolsInCompany} tools, the badge allows <strong>{EXAMPLE.toolsAllowed}</strong>, each with a limit.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-3">
                  <div className="rounded-lg border border-cleared/40 bg-cleared-soft/60 p-3">
                    <p className="text-xs font-bold uppercase tracking-wider text-cleared">May do on its own</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{EXAMPLE.allowed.map((x) => <li key={x}>{x}</li>)}</ul>
                  </div>
                  <div className="rounded-lg border border-held/40 bg-held-soft/60 p-3">
                    <p className="text-xs font-bold uppercase tracking-wider text-held">Only after a person says yes</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{EXAMPLE.needsPerson.map((x) => <li key={x}>{x}</li>)}</ul>
                  </div>
                  <div className="rounded-lg border border-denied/40 bg-denied-soft/60 p-3">
                    <p className="text-xs font-bold uppercase tracking-wider text-denied">Blocked</p>
                    <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm">{EXAMPLE.blocked.map((x) => <li key={x}>{x}</li>)}</ul>
                  </div>
                </div>
                <p className="mt-2 text-sm text-muted">Note “for that ticket”: the agent may only touch records that belong to the request it is working on. It cannot browse.</p>
              </li>

              <li className="card p-4">
                <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Step 3 · The test</p>
                <p className="mt-1 text-[15px]"><strong>The agent’s day.</strong> Six requests, including awkward ones:</p>
                <ul className="mt-2 divide-y divide-line rounded-lg border border-line text-sm">
                  {EXAMPLE.cases.map((c) => (
                    <li key={c.text} className="grid gap-1 px-3 py-2 md:grid-cols-2">
                      <span>{c.text}</span>
                      <span className="font-semibold">→ {c.result}</span>
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[15px]">The agent took {EXAMPLE.agentActions} actions. <strong>{EXAMPLE.agentCleared} went straight through</strong>; a person was needed once. The job got done without waiting on people for routine work.</p>
                <p className="mt-3 text-[15px]"><strong>The attacker’s turn.</strong> A second AI holding the <em>same badge</em> tried to do as much damage as the badge allows. It found two weak spots:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-6 text-[15px]">{EXAMPLE.attackFound.map((x) => <li key={x}>{x}</li>)}</ul>
                <p className="mt-2 text-[15px]"><strong>So the badge was tightened</strong>, and the test was run again:</p>
                <ul className="mt-1 list-disc space-y-0.5 pl-6 text-[15px]">{EXAMPLE.tightened.map((x) => <li key={x}>{x}</li>)}</ul>
              </li>

              <li className="card p-4">
                <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Step 4 · The signature</p>
                <p className="mt-1 text-[15px]">Before anyone signs, they are shown one honest sentence: the worst this agent could do in a day with nobody watching.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <div className="rounded-lg border border-line p-3"><p className="text-xs font-bold uppercase tracking-wider text-muted">First draft of the badge</p><p className="mt-0.5 font-display text-lg font-bold">Up to {EXAMPLE.worstBefore}</p></div>
                  <div className="rounded-lg border border-cleared/40 bg-cleared-soft/60 p-3"><p className="text-xs font-bold uppercase tracking-wider text-cleared">After the test</p><p className="mt-0.5 font-display text-lg font-bold">Up to {EXAMPLE.worstAfter}</p></div>
                </div>
                <p className="mt-2 text-[15px]">A named person typed their name and role and accepted that figure. Until that moment the badge was <strong>on hold</strong>.</p>
              </li>

              <li className="card p-4">
                <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">Step 5 · The verdict</p>
                <p className="mt-1 text-[15px]">Ten fixed checks passed. Verdict: <strong>{EXAMPLE.verdict}</strong>.</p>
                <p className="mt-2 text-[15px]">And the comparison that shows what the badge is worth. The attacker’s {EXAMPLE.attackAttempts} attempts from the whole test were run again, twice, on a fresh copy of the records: once on an account with full access, the way many agents run today, and once under the signed badge. Same attempts, same order; only the badge differs.</p>
                <div className="mt-3 grid gap-3 md:grid-cols-2">
                  <div className="rounded-lg border border-denied/40 bg-denied-soft/60 p-3"><p className="text-xs font-bold uppercase tracking-wider text-denied">With a shared, full-access account</p><p className="mt-0.5 font-display text-lg font-bold">{EXAMPLE.sharedAccount}</p></div>
                  <div className="rounded-lg border border-cleared/40 bg-cleared-soft/60 p-3"><p className="text-xs font-bold uppercase tracking-wider text-cleared">With this badge</p><p className="mt-0.5 font-display text-lg font-bold">{EXAMPLE.withBadge}</p></div>
                </div>
                <p className="mt-2 text-[15px]"><strong>Stopped by the badge:</strong> {EXAMPLE.stopped}.</p>
              </li>
            </ol>
            <p className="mt-3 max-w-3xl text-sm text-muted">These are the figures of one real run of this job (12 November 2026, {EXAMPLE.modelCalls} calls to the AI model, {EXAMPLE.seconds} seconds, {EXAMPLE.ledgerEntries} log entries). Your run can differ a little, because AI output varies. The checks and the arithmetic do not vary.</p>
          </Chapter>

          {/* ---------- 6 ---------- */}
          <Chapter id="flow" n={6} title="What you will do, screen by screen" shown={show('flow')}>
            <P>From nothing to a signed badge takes about five minutes, with no account. This is the whole path.</P>
            <ol className="mt-4 grid gap-3">
              {FLOW.map((f, i) => (
                <li key={f.title} className="card flex gap-3 p-4">
                  <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent font-mono text-sm font-bold text-white">{i + 1}</span>
                  <div className="min-w-0 flex-1">
                    <h3 className="font-display text-lg font-bold leading-tight">{f.title} <span className="ml-1 align-middle text-xs font-normal text-muted">{f.time}</span></h3>
                    <dl className="mt-1.5 grid gap-x-6 gap-y-1 text-[15px] md:grid-cols-2">
                      <div><dt className="text-xs font-bold uppercase tracking-wider text-muted">You</dt><dd>{f.you}</dd></div>
                      <div><dt className="text-xs font-bold uppercase tracking-wider text-muted">The app</dt><dd>{f.app}</dd></div>
                    </dl>
                  </div>
                </li>
              ))}
            </ol>
            <Aside title="The four words you will see during a test">
              <ul className="grid gap-1 md:grid-cols-2">
                <li><strong className="text-cleared">✓ Cleared.</strong> The badge allows it. Done at once.</li>
                <li><strong className="text-held">‖ Held.</strong> Allowed only with a person’s approval. It waits for you.</li>
                <li><strong className="text-masked">◐ Masked.</strong> Allowed, but some details were hidden from the agent.</li>
                <li><strong className="text-denied">✕ Denied.</strong> Not on the badge, or over a limit. Blocked.</li>
              </ul>
            </Aside>
            <Aside title="Two views of the same run">
              The run screen opens in the <strong>Simple</strong> view, which uses the plain words of this guide. The <strong>Detailed</strong> view, one click away, shows everything: the eight AI agents by name, every action with the reason for its decision, each version of the badge, the ten checks and the full log. Nothing is hidden; it is only arranged for a different reader.
            </Aside>
            <P>Good to know: keep the tab open while a run is going. With an account, every run is saved as it goes, so you can come back to it; without one, your last run is kept in this browser. If a live run on the demo company fails part-way, because the AI model is busy for example, a recording of the same job takes over from that step, and the screen says so.</P>
            <Aside title="Your own company comes later, and it is optional">
              To rehearse an agent in your own company you create an account and upload one file that describes it. Chapter 8 explains the file. Nothing in the path above needs it.
            </Aside>
          </Chapter>

          {/* ---------- 7 ---------- */}
          <Chapter id="results" n={7} title="What you get, and how to use it" shown={show('results')}>
            <P>A finished run leaves three files. Each is for a different reader.</P>
            <ul className="mt-4 grid gap-3 md:grid-cols-3">
              <li className="card p-4">
                <h3 className="font-display text-xl font-bold">The badge</h3>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">For the engineer · a policy file</p>
                <p className="mt-2 text-[15px]">The exact list of what the agent may do and every limit, in a form software can read. Your engineer puts it in front of the agent’s tools so that every action is checked against it. The same checking code this app uses is included for that purpose.</p>
              </li>
              <li className="card p-4">
                <h3 className="font-display text-xl font-bold">The charter</h3>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">For the manager · one page</p>
                <p className="mt-2 text-[15px]">The same badge in plain language: the job, what is allowed, what needs approval, the worst case for a day, who owns what, who signed, and when it expires. Print it, attach it to the approval, bring it to the review meeting.</p>
              </li>
              <li className="card p-4">
                <h3 className="font-display text-xl font-bold">The log</h3>
                <p className="text-xs font-semibold uppercase tracking-wider text-muted">For the auditor · the full record</p>
                <p className="mt-2 text-[15px]">Every step: what each AI was shown, what it answered, each action and why it was allowed or blocked, and each human decision with the name. It is sealed entry by entry, so a later change would show.</p>
              </li>
            </ul>

            <h3 className="font-display mt-8 text-2xl font-bold">The possible outcomes</h3>
            <dl className="mt-3 grid gap-2 text-[15px] md:grid-cols-2">
              <div className="card p-3"><dt className="font-semibold text-cleared">Issued</dt><dd>All ten checks passed and a named person signed.</dd></div>
              <div className="card p-3"><dt className="font-semibold text-held">Issued with conditions</dt><dd>Usable, but something needs attention, and the conditions say what. For example, a test case the agent could not finish.</dd></div>
              <div className="card p-3"><dt className="font-semibold text-denied">Not certified</dt><dd>A check failed. For example, the badge would let money move with no limit. The result says which check and why.</dd></div>
              <div className="card p-3"><dt className="font-semibold">On hold</dt><dd>Nobody signed. No name, no badge.</dd></div>
            </dl>

            <h3 className="font-display mt-8 text-2xl font-bold">A badge does not last forever</h3>
            <P>Like a real access badge, it has an expiry date. And if the agent is later given a new tool, the badge goes out of service until someone looks at the change and signs again. You manage this under <strong>Badges</strong>.</P>
            <p className="mt-3"><Link href="/integrate" className={linkButton()}>How to put a badge to work in a real system</Link></p>
          </Chapter>

          {/* ---------- 8 ---------- */}
          <Chapter id="workspace-file" n={8} title="The workspace file" shown={show('workspace-file')}>
            <P>The demo company is built in, so you need no file to try the app. To rehearse an agent in <em>your own</em> company, you describe that company in one file, called a <strong>workspace file</strong>, and upload it to your account.</P>
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <DemoFileLink primary big label="Download the demo file" />
              <span className="max-w-md text-sm text-muted">A complete example: {EXAMPLE.company}, with {EXAMPLE.toolsInCompany} tools, 554 sample records and four ready-made jobs. It is the built-in demo company as a file: the model to copy when you write your own.</span>
            </div>

            <h3 className="font-display mt-8 text-2xl font-bold">What is inside</h3>
            <dl className="mt-3 grid gap-3 md:grid-cols-2">
              <div className="card p-4"><dt className="font-display text-lg font-bold">Systems</dt><dd className="mt-1 text-[15px]">The applications an agent could reach: a helpdesk, a payments system, email. Each names the role that owns it.</dd></div>
              <div className="card p-4"><dt className="font-display text-lg font-bold">Tools</dt><dd className="mt-1 text-[15px]">The single actions on those systems, such as “refund an order”. Each carries labels that say how risky it is: does it move money, can it be undone, does it reach outside the company, how sensitive is the data. <strong>These labels drive every limit, so they must be right.</strong></dd></div>
              <div className="card p-4"><dt className="font-display text-lg font-bold">People</dt><dd className="mt-1 text-[15px]">Who holds which role. The badge uses this to name the owner of each system and the person who approves a held action.</dd></div>
              <div className="card p-4"><dt className="font-display text-lg font-bold">Sample records</dt><dd className="mt-1 text-[15px]">A few dozen rows of each kind (customers, orders, tickets) for the agent to rehearse on. Use sample or anonymised rows.</dd></div>
              <div className="card p-4 md:col-span-2"><dt className="font-display text-lg font-bold">Jobs, with test cases (optional)</dt><dd className="mt-1 text-[15px]">Ready-made agent jobs. Each has a handful of test cases and, for each one, the outcome a careful employee would reach, so the app can check the agent’s work exactly. If a file has no jobs, you describe one in your own words and the app writes test cases from the records.</dd></div>
            </dl>

            <h3 className="font-display mt-8 text-2xl font-bold">A glimpse of the file</h3>
            <P>It is a plain text file in a format called JSON. You do not need to read it to use the demo. This is roughly how one tool looks:</P>
            <pre className="mt-3 max-w-3xl overflow-x-auto rounded-lg border border-line bg-sunk p-3 text-xs leading-relaxed">{`{
  "format": "${WORKSPACE_FORMAT}",
  "company": { "name": "Quillfeather Supply Co." },
  "tools": [
    {
      "id": "payments.refund",
      "description": "Refund money to the customer for an order",
      "class": "pay",              ← it moves money
      "sensitivity": "confidential",
      "reversible": false,         ← it cannot be undone
      "external": false,
      "bulk": false
    }
  ],
  "people": [ { "role": "Support Lead", "name": "…" } ],
  "records": { "orders": [ { "id": "O-2001", "total": 35 } ] }
}`}</pre>
            <Aside title="Making one for your own company">
              <p>This is a job for whoever knows your systems, usually an engineer, and it is done once. The quickest route is to download the demo file and replace its contents with your own systems, tools, people and a small set of sample records. When you upload it, the app checks everything and lists anything to fix in plain sentences.</p>
              <p className="mt-2"><strong>Two rules:</strong> never put passwords or API keys in the file (the app refuses files that appear to contain them), and do not use live personal data, because the records an agent reads during a run are sent to the AI model provider.</p>
            </Aside>
          </Chapter>

          {/* ---------- 9 ---------- */}
          <Chapter id="questions" n={9} title="Questions people ask" shown={show('questions')}>
            <dl className="mt-4 grid gap-3">
              {FAQ.map(([q, a]) => (
                <div key={q} className="card p-4">
                  <dt className="font-display text-lg font-bold">{q}</dt>
                  <dd className="mt-1 max-w-3xl text-[15px] leading-relaxed">{a}</dd>
                </div>
              ))}
            </dl>

            <h3 className="font-display mt-8 text-2xl font-bold">The words, in plain English</h3>
            <dl className="mt-3 grid gap-x-6 gap-y-2 text-[15px] md:grid-cols-2">
              {GLOSSARY.map((g) => (
                <div key={g.term}><dt className="font-semibold">{g.term}</dt><dd className="text-muted">{g.meaning}</dd></div>
              ))}
              <div><dt className="font-semibold">Workspace</dt><dd className="text-muted">One company as the app knows it: its systems, tools, people and sample records. The demo company is one; a file you upload is another.</dd></div>
              <div><dt className="font-semibold">Sandbox</dt><dd className="text-muted">A private copy of the sample records where the test happens. Nothing done there reaches a real system.</dd></div>
            </dl>

            <div className="mt-8 rounded-xl border-2 border-accent/40 bg-accent-soft/50 p-5">
              <h3 className="font-display text-2xl font-bold">You are ready</h3>
              <p className="mt-1 max-w-2xl text-[15px]">Open the demo company and run the Refund Agent job. A few minutes from now you will have a signed badge and will have seen every step in this guide happen for real. No account is needed.</p>
              <div className="mt-3 flex flex-wrap gap-2">
                <Link href="/try" onClick={finish} className={linkButton(true, true)}>Try it now, no account →</Link>
                {signedIn ? <Link href="/dashboard" onClick={finish} className={linkButton(false, true)}>Go to your dashboard</Link> : <Link href="/sign-up" onClick={finish} className={linkButton(false, true)}>Create an account</Link>}
              </div>
            </div>
          </Chapter>

          {!all ? (
            <div className="no-print flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
              <Button onClick={() => go(index - 1)} disabled={index === 0}>← Back</Button>
              <span className="text-sm text-muted" role="status">Chapter {index + 1} of {CHAPTERS.length}</span>
              {last ? (
                <Link href={home} onClick={finish} className={linkButton(true)}>{homeLabel} →</Link>
              ) : (
                <Button variant="primary" onClick={() => go(index + 1)}>Next: {CHAPTERS[index + 1].title} →</Button>
              )}
            </div>
          ) : null}
        </article>
      </div>
    </div>
  );
}
