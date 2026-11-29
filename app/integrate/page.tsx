import type { Metadata } from 'next';
import Link from 'next/link';
import { Op } from '@/components/ui';

export const metadata: Metadata = { title: 'Use a badge' };

const SNIPPET = `import { createGateway } from 'badge-gateway';
import badge from './badge-bdg_refund_7f3a.json';   // the policy file you downloaded
import catalog from './catalog.json';               // the tools of your workspace

const gateway = createGateway({ badge, catalog });

async function runTool(call: ToolCall, ctx: Context) {
  const decision = gateway.decide(call, ctx.workItem);
  ledger.append({ call, decision });

  if (decision.result === 'deny') {
    gateway.record(call, decision);
    return { error: decision.reason };
  }
  if (decision.result === 'hold') {
    const approved = await requestHumanApproval(call, decision);
    if (!approved) return { error: 'DENIED_BY_REVIEWER' };
  }
  const result = await tools.execute(call, decision.enforce);
  gateway.record(call, decision, { executed: true });
  return result;
}`;

const th = 'border-b border-line py-1.5 pr-3 text-left text-xs font-semibold text-muted';
const td = 'border-b border-line py-1.5 pr-3 align-top text-sm';

export default function IntegratePage() {
  return (
    <article className="mx-auto max-w-4xl">
      <h1 className="font-display text-4xl font-bold">Applying a badge to an existing agent</h1>
      <p className="mt-2 text-lg text-muted">
        A badge is a policy file. It does nothing until something enforces it. There are three ways to make a real agent obey the badge you signed; most teams use the third together with one of the first two.
      </p>

      <h2 className="font-display mt-8 text-2xl font-bold">Three roads</h2>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[640px]">
          <thead><tr><th className={th}>Road</th><th className={th}>Who does it</th><th className={th}>Change to the agent’s code</th><th className={th}>When to choose it</th></tr></thead>
          <tbody>
            <tr><td className={`${td} font-semibold`}>1. Trim the agent’s credentials to match the badge</td><td className={td}>IT or platform administrator</td><td className={td}>None</td><td className={td}>The systems already support fine-grained scopes</td></tr>
            <tr><td className={`${td} font-semibold`}>2. Put the gateway module between the agent and its tools</td><td className={td}>The agent’s developer</td><td className={td}>One call site</td><td className={td}>The systems’ own permissions are too coarse for limits such as daily caps</td></tr>
            <tr><td className={`${td} font-semibold`}>3. Add the ledger fields to the agent’s logging</td><td className={td}>The agent’s developer</td><td className={td}>A logging adapter</td><td className={td}>Always, alongside either road above</td></tr>
          </tbody>
        </table>
      </div>

      <h2 className="font-display mt-8 text-2xl font-bold">The gateway module</h2>
      <p className="mt-1 text-sm">
        The module in <Op>packages/badge-gateway</Op> is the code that enforced the badge during probation. It wraps the one function in your agent that executes tools. There is no model in it and no network call.
      </p>
      <pre className="mt-2 overflow-x-auto rounded-lg border border-line bg-ink p-4 font-mono text-[12.5px] leading-relaxed text-card"><code>{SNIPPET}</code></pre>
      <ul className="mt-3 list-disc space-y-1 pl-6 text-sm">
        <li><Op>decision.enforce</Op> tells your executor what to apply to the result: the field mask, the record cap and the row scope.</li>
        <li>Row scope and per-item limits need to know the agent’s current task: pass <Op>workItemId</Op> on the call and the records that belong to it in <Op>ctx.workItem.linkedRecords</Op>.</li>
        <li>Counters live in memory. If the agent runs in several processes, persist <Op>gateway.dump()</Op> in a shared store.</li>
        <li>An expired, revoked or on-hold badge denies every call. Reload the badge whenever it is re-certified.</li>
      </ul>

      <h2 className="font-display mt-8 text-2xl font-bold">The ledger fields</h2>
      <p className="mt-1 text-sm">Whichever road you take, log these for every agent step and tool call, so any outcome can be traced back to what the model saw and who decided.</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[480px]">
          <thead><tr><th className={th}>What to record</th><th className={th}>Ledger field</th></tr></thead>
          <tbody>
            <tr><td className={td}>The input</td><td className={`${td} font-mono text-xs`}>input.full</td></tr>
            <tr><td className={td}>The retrieval context</td><td className={`${td} font-mono text-xs`}>retrievedContext</td></tr>
            <tr><td className={td}>The model and prompt version in use</td><td className={`${td} font-mono text-xs`}>model, promptVersion, promptHash</td></tr>
            <tr><td className={td}>The confidence level</td><td className={`${td} font-mono text-xs`}>confidence</td></tr>
            <tr><td className={td}>Who reviewed it</td><td className={`${td} font-mono text-xs`}>reviewer.name, reviewer.role</td></tr>
            <tr><td className={td}>What they overrode</td><td className={`${td} font-mono text-xs`}>reviewer.overrides, reviewer.note</td></tr>
            <tr><td className={td}>The call and the gateway’s decision</td><td className={`${td} font-mono text-xs`}>toolCall, decision</td></tr>
          </tbody>
        </table>
      </div>

      <h2 className="font-display mt-8 text-2xl font-bold">How the badge maps to identity platforms</h2>
      <p className="mt-1 text-sm text-muted">These mappings are conceptual. Check each one against the vendor’s current documentation before use.</p>
      <div className="mt-2 overflow-x-auto">
        <table className="w-full min-w-[520px]">
          <thead><tr><th className={th}>Badge element</th><th className={th}>Typical counterpart</th></tr></thead>
          <tbody>
            <tr><td className={`${td} font-semibold`}>Named risk owner</td><td className={td}>The accountable person on the agent’s identity. Some platforms call this a sponsor and require one.</td></tr>
            <tr><td className={`${td} font-semibold`}>Grants</td><td className={td}>Scopes, roles or access packages on the agent’s identity</td></tr>
            <tr><td className={`${td} font-semibold`}>Expiry</td><td className={td}>Time-bound credentials or an access review date</td></tr>
            <tr><td className={`${td} font-semibold`}>Review lane</td><td className={td}>An approval workflow, or a human-in-the-loop step in the agent runtime</td></tr>
            <tr><td className={`${td} font-semibold`}>Daily caps, per-item caps and row scope</td><td className={td}>Usually not expressible in the identity platform, so the gateway enforces them</td></tr>
          </tbody>
        </table>
      </div>

      <h2 className="font-display mt-8 text-2xl font-bold">Where the catalog comes from</h2>
      <p className="mt-1 text-sm">
        The gateway needs two files: the badge, and the catalog it was designed against, which is the list of tools with their risk labels. Both come from the result of a run. Under <strong>Take it with you</strong>, download the badge file; under <strong>What happens on Monday?</strong>, choose <strong>Download the tool list the gateway needs</strong>. That file is already in the shape <Op>createGateway</Op> reads, so the two imports in the code above work as written. With an account, the badge is also kept under <Link href="/registry" className="font-semibold text-accent underline">your badges</Link>.
      </p>
      <p className="mt-2 text-sm text-muted">
        A workspace file holds the same information under everyday names (<Op>tools</Op>, <Op>people</Op>). It is what you upload, not what the gateway reads: use the tool list from the result.
      </p>

      <h2 className="font-display mt-8 text-2xl font-bold">Before you rely on a badge in production</h2>
      <ul className="mt-2 list-disc space-y-1 pl-6 text-sm">
        <li>Check that the tool labels in your workspace file match the real tools. Every limit is derived from them.</li>
        <li>Rehearse on records that look like your real ones: the same kinds of amounts, the same awkward cases.</li>
        <li>Decide who the risk owner is before the run, and have that person read the worst case for a day before signing.</li>
        <li>Have your own legal or compliance team review the charter wording and what a signature means in your organisation.</li>
        <li>Put an expiry in your calendar, and re-certify whenever the agent gets a new tool.</li>
      </ul>

      <p className="mt-8 text-sm">
        New here? <Link href="/try" className="font-semibold text-accent underline">Run the demo company</Link>, which needs no account, and download the badge and the tool list from its result. <Link href="/guide" className="font-semibold text-accent underline">The guide</Link> explains each step.
      </p>
    </article>
  );
}
