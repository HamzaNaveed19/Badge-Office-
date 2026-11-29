/**
 * Capability probe (T-003). Runs against any OpenAI-compatible endpoint and
 * reports what it supports, so the transport flags can be set from evidence:
 *
 *   npm run probe-llm
 *
 * It checks: listing models, a plain call, JSON mode, native tool calling,
 * three parallel calls, latency, and the rate-limit headers. The API key is
 * never printed.
 */
import OpenAI from 'openai';
import { getConfig } from '@/lib/config';
import { loadEnv } from './_env';

loadEnv();
const { llm } = getConfig();

function line(name: string, ok: boolean | 'skip', detail = ''): void {
  const mark = ok === 'skip' ? 'SKIP' : ok ? ' OK ' : 'FAIL';
  console.log(`[${mark}] ${name}${detail ? `  ${detail}` : ''}`);
}

const short = (err: unknown) => {
  const message = (err as Error)?.message ?? String(err);
  return (llm.apiKey ? message.split(llm.apiKey).join('[redacted]') : message).replace(/\s+/g, ' ').slice(0, 200);
};

async function main(): Promise<void> {
  if (!llm.baseUrl || !llm.apiKey || !llm.model) {
    console.log('Set LITELLM_BASE_URL, LITELLM_API_KEY and LITELLM_MODEL in .env.local first.');
    process.exit(1);
  }
  console.log(`Endpoint: ${llm.baseUrl}\nModel:    ${llm.model}\n`);
  const client = new OpenAI({ baseURL: llm.baseUrl, apiKey: llm.apiKey, maxRetries: 0, timeout: 45_000 });
  const base = { model: llm.model, temperature: 0.2, max_tokens: 300 };
  const extra = llm.reasoningEffort ? { reasoning_effort: llm.reasoningEffort as OpenAI.ReasoningEffort } : {};

  try {
    const models = await client.models.list();
    const ids = models.data.map((m) => m.id);
    line('List models', true, `${ids.length} models${ids.includes(llm.model) ? `; ${llm.model} is listed` : `; ${llm.model} is NOT in the list`}`);
  } catch (err) {
    line('List models', false, short(err));
  }

  let latency = 0;
  try {
    const t = Date.now();
    const { data, response } = await client.chat.completions.create({ ...base, ...extra, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] }).withResponse();
    latency = Date.now() - t;
    line('Plain call', true, `${latency} ms; reply "${(data.choices[0]?.message?.content ?? '').trim().slice(0, 40)}"; tokens ${data.usage?.prompt_tokens}/${data.usage?.completion_tokens}`);
    const limits = ['x-ratelimit-limit-requests', 'x-ratelimit-limit-tokens', 'x-ratelimit-remaining-tokens'].map((h) => `${h.replace('x-ratelimit-', '')}=${response.headers.get(h) ?? 'n/a'}`).join(', ');
    line('Rate-limit headers', response.headers.get('x-ratelimit-limit-tokens') !== null, limits);
  } catch (err) {
    line('Plain call', false, short(err));
  }

  // The smaller model for the short steps, when one is named: it must answer on the same key.
  if (llm.fastModel) {
    try {
      const t = Date.now();
      const data = await client.chat.completions.create({ model: llm.fastModel, temperature: 0.2, max_tokens: 300, messages: [{ role: 'user', content: 'Reply with the single word: ready' }] });
      line(`Fast model (${llm.fastModel})`, true, `${Date.now() - t} ms; reply "${(data.choices[0]?.message?.content ?? '').trim().slice(0, 40)}"`);
    } catch (err) {
      line(`Fast model (${llm.fastModel})`, false, `${short(err)}. Leave LITELLM_MODEL_FAST empty until this passes: every step then uses ${llm.model}.`);
    }
  } else {
    line('Fast model', 'skip', 'LITELLM_MODEL_FAST is not set, so every step uses the main model');
  }

  try {
    const res = await client.chat.completions.create({ ...base, ...extra, response_format: { type: 'json_object' }, messages: [{ role: 'system', content: 'Reply with one JSON object only.' }, { role: 'user', content: 'Return {"ok": true, "sum": 2 + 3 as a number}' }] });
    const parsed = JSON.parse(res.choices[0]?.message?.content ?? '') as { sum?: number };
    line('JSON mode (response_format json_object)', parsed.sum === 5, 'set USE_JSON_MODE=on only if this is reliably OK; the plain JSON protocol needs no JSON mode');
  } catch (err) {
    line('JSON mode (response_format json_object)', false, short(err));
  }

  try {
    const res = await client.chat.completions.create({
      ...base,
      ...extra,
      messages: [{ role: 'user', content: 'What is the status of order O-1042? Use the tool.' }],
      tools: [{ type: 'function', function: { name: 'get_order', description: 'Read one order', parameters: { type: 'object', properties: { orderId: { type: 'string' } }, required: ['orderId'] } } }],
    });
    const call = res.choices[0]?.message?.tool_calls?.[0];
    line('Native tool calling', !!call, call ? 'supported (the app does not need it: USE_NATIVE_TOOLS stays off unless you choose otherwise)' : 'no tool call returned');
  } catch (err) {
    line('Native tool calling', false, short(err));
  }

  try {
    const t = Date.now();
    const results = await Promise.allSettled([1, 2, 3].map((n) => client.chat.completions.create({ ...base, ...extra, max_tokens: 60, messages: [{ role: 'user', content: `Reply with the number ${n}` }] })));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult | undefined;
    line('Three parallel calls', ok === 3, `${ok}/3 succeeded in ${Date.now() - t} ms${failed ? `; first failure: ${short(failed.reason)}` : ''}`);
  } catch (err) {
    line('Three parallel calls', false, short(err));
  }

  console.log(`\nSuggested settings: USE_JSON_MODE=off (the JSON protocol does not need it), USE_NATIVE_TOOLS=off, MAX_PARALLEL_LLM_CALLS=${latency && latency < 4000 ? 3 : 2}.`);
}

main().catch((err) => {
  console.error(short(err));
  process.exit(1);
});
