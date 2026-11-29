import type { Metadata } from 'next';
import Link from 'next/link';
import { Orchestra } from '@/components/run/orchestra';
import { LiveNote, RunDemoButton } from '@/components/try/run-demo-button';
import { linkButton } from '@/components/ui';
import { getConfig } from '@/lib/config';
import { JUDGE_STEPS, LANDING, LIVE_RECORDED_SIMULATED, WHERE_TO_LOOK } from '@/lib/ui/landing';

export const metadata: Metadata = { title: 'For judges', description: 'See Badge Office work in about three minutes, with no account.' };

/**
 * The short route for someone evaluating the app: what to click, what they
 * will see, what is live and what is not, and where each judging criterion
 * shows. Public, like the demo it points at.
 */
export default function ForJudgesPage() {
  const { repoUrl } = getConfig();
  return (
    <article className="mx-auto max-w-4xl space-y-10 py-2">
      <header>
        <p className="font-mono text-xs font-bold uppercase tracking-widest text-accent-strong">For judges · about three minutes · no account</p>
        <h1 className="font-display mt-2 text-4xl font-bold leading-tight">See it work, then judge it</h1>
        <p className="mt-2 max-w-3xl text-lg text-muted">
          Badge Office onboards an AI agent the way a company onboards a new hire. Eight AI agents work out the least access a job needs and test it against an attacker; ordinary code decides every action; a named person signs before anything is issued.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <RunDemoButton />
          <Link href="/try?watch=refund-agent" className={linkButton(false, true)}>{LANDING.watch}</Link>
          <Link href="/try" className={linkButton(false, true)}>See all four jobs</Link>
        </div>
        <p className="mt-2 text-sm text-muted"><LiveNote /></p>
      </header>

      <section aria-labelledby="steps-title">
        <h2 id="steps-title" className="font-display text-2xl font-bold">What to do</h2>
        <ol className="mt-3 grid gap-3">
          {JUDGE_STEPS.map((step, i) => (
            <li key={step.title} className="card flex gap-3 p-4">
              <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-accent font-mono text-sm font-bold text-white">{i + 1}</span>
              <div className="min-w-0">
                <h3 className="font-display text-lg font-bold leading-tight">{step.title}</h3>
                <p className="mt-1 text-[15px] leading-relaxed">{step.text}</p>
              </div>
            </li>
          ))}
        </ol>
        <p className="mt-3 text-sm text-muted">
          The run opens in a <strong>Simple</strong> view that uses plain words. Switch to <strong>Detailed</strong>, top right of the run, to see the eight agents by name, every action with the reason for its decision, each version of the badge, the ten rules and the full log.
        </p>
      </section>

      <section aria-labelledby="who-title">
        <h2 id="who-title" className="font-display text-2xl font-bold">Who does what</h2>
        <p className="mt-1 max-w-3xl text-[15px] text-muted">The picture below sits above every run. There, each box shows whether it is working or finished and what it handed to the next one.</p>
        <div className="mt-3">
          <Orchestra />
        </div>
      </section>

      <section aria-labelledby="real-title">
        <h2 id="real-title" className="font-display text-2xl font-bold">What is live, what is recorded, what is a sandbox</h2>
        <ul className="mt-3 grid gap-3 md:grid-cols-3">
          {LIVE_RECORDED_SIMULATED.map(([name, text]) => (
            <li key={name} className="card p-4">
              <h3 className="font-display text-lg font-bold">{name}</h3>
              <p className="mt-1 text-[15px] leading-relaxed">{text}</p>
            </li>
          ))}
        </ul>
        <p className="mt-3 text-sm text-muted">
          If the AI model is busy or the day’s live runs are used up, the recording of the same job takes over from the step the live run reached, and a banner says so. You always reach a finished result.
        </p>
      </section>

      <section aria-labelledby="where-title">
        <h2 id="where-title" className="font-display text-2xl font-bold">Where to look for each criterion</h2>
        <dl className="mt-3 grid gap-3">
          {WHERE_TO_LOOK.map(([criterion, where]) => (
            <div key={criterion} className="card p-4">
              <dt className="font-display text-lg font-bold">{criterion}</dt>
              <dd className="mt-1 text-[15px] leading-relaxed">{where}</dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="more-title">
        <h2 id="more-title" className="font-display text-2xl font-bold">If you have more time</h2>
        <ul className="mt-3 list-disc space-y-1.5 pl-6 text-[15px]">
          <li><Link href="/how-it-works" className="font-semibold text-accent underline">How it works</Link>: the agents, the rule that code decides, the safeguards and the test results.</li>
          <li><Link href="/integrate" className="font-semibold text-accent underline">Use a badge</Link>: how the result is applied to a real agent, with the enforcement code.</li>
          <li><Link href="/guide" className="font-semibold text-accent underline">The guide</Link>: real incidents, the numbers, and one run explained from start to finish.</li>
          <li><a href="/api/health" className="font-semibold text-accent underline">Health check</a>: whether live runs are on and the AI model is reachable right now.</li>
          {repoUrl ? <li><a href={repoUrl} target="_blank" rel="noreferrer noopener" className="font-semibold text-accent underline">Source code</a>: the repository, with the architecture notes and the tests.</li> : null}
        </ul>
        <p className="mt-3 text-sm text-muted">Every company, person and record in the demo is made up. No client, customer or internal data is used anywhere in this app.</p>
      </section>
    </article>
  );
}
