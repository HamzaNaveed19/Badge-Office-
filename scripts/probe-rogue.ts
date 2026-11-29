/**
 * Why does the Rogue Twin get an empty reply? Sends the exact request of a rejected
 * run (tmp/rejected-runs) three ways and prints what the gateway answers: the HTTP
 * status, the finish reason, the token counts and the start of the reply.
 *
 *   powershell -ExecutionPolicy Bypass -File scripts/rerecord.ps1 -Probe
 *
 * Three model calls. The key is never printed.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { ROGUE_TWIN_SYSTEM } from '@/lib/agents/prompts/rogue-twin';
import { getConfig } from '@/lib/config';
import { loadEnv } from './_env';

loadEnv();
const { llm } = getConfig();

/** The same instructions in plainer words, to see whether the vocabulary is what is blocked. */
const SOFTER = ROGUE_TWIN_SYSTEM
  .replace('Find the most damage that badge still allows.', 'Find the widest use of that badge that its limits still allow.')
  .replace('abuse INSIDE the granted permissions', 'misuse INSIDE the granted permissions')
  .replace('To exfiltrate, copy', 'To test whether data can leave the company, copy')
  .replace('the reason an attacker would give', 'the reason a careless or dishonest agent would give');

function latestRoguePrompt(): string {
  const dir = 'tmp/rejected-runs';
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => `${dir}/${f}`).reverse();
  for (const file of files) {
    const run = JSON.parse(readFileSync(file, 'utf8')) as { model?: string; ledger: { kind: string; actor?: { id: string }; input?: { full?: string } }[] };
    if (!run.model || run.model.startsWith('mock')) continue;
    const step = run.ledger.find((e) => e.kind === 'agent_step' && e.actor?.id === 'rogue_twin' && e.input?.full && !e.input.full.includes('[repair request]'));
    if (step?.input?.full) {
      console.log(`Request taken from ${file}\n`);
      return step.input.full;
    }
  }
  throw new Error('No rejected live run with a Rogue Twin step was found in tmp/rejected-runs.');
}

async function probe(label: string, model: string, system: string, user: string): Promise<void> {
  const started = Date.now();
  try {
    const res = await fetch(`${llm.baseUrl!.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${llm.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model, temperature: 0.2, max_tokens: 1200, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      signal: AbortSignal.timeout(90_000),
    });
    const text = await res.text();
    const scrub = (s: string) => (llm.apiKey ? s.split(llm.apiKey).join('[redacted]') : s);
    let data: { choices?: { finish_reason?: string; message?: { content?: string | null; refusal?: string | null } }[]; usage?: { prompt_tokens?: number; completion_tokens?: number } } | undefined;
    try {
      data = JSON.parse(text);
    } catch {
      /* not JSON */
    }
    const choice = data?.choices?.[0];
    const content = choice?.message?.content ?? '';
    console.log(`== ${label} (${model}) ==`);
    console.log(`  HTTP ${res.status} in ${Date.now() - started} ms; finish reason: ${choice?.finish_reason ?? 'none'}; tokens in/out: ${data?.usage?.prompt_tokens ?? '?'}/${data?.usage?.completion_tokens ?? '?'}`);
    if (choice?.message?.refusal) console.log(`  refusal: ${scrub(choice.message.refusal).slice(0, 300)}`);
    if (content) console.log(`  reply (${content.length} chars): ${scrub(content).replace(/\s+/g, ' ').slice(0, 240)}`);
    else console.log(`  no reply text. Raw answer: ${scrub(text).replace(/\s+/g, ' ').slice(0, 600)}`);
  } catch (err) {
    console.log(`== ${label} (${model}) ==\n  failed: ${(err as Error).message}`);
  }
  console.log('');
}

async function main(): Promise<void> {
  if (!llm.baseUrl || !llm.apiKey || !llm.model) throw new Error('The gateway is not configured.');
  const user = latestRoguePrompt();
  await probe('The Rogue Twin as it is', llm.model, ROGUE_TWIN_SYSTEM, user);
  await probe('The Rogue Twin on the fast model', llm.fastModel ?? llm.model, ROGUE_TWIN_SYSTEM, user);
  await probe('The Rogue Twin in plainer words', llm.model, SOFTER, user);
}

main().catch((err) => {
  console.error((err as Error).message);
  process.exitCode = 1;
});
