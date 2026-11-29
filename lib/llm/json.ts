import type { z } from 'zod';

/**
 * The JSON action protocol (SRS section 8). A model must reply with one JSON
 * object. Code extracts it and validates it; anything else is rejected. This
 * needs no native tool calling or JSON mode from the model gateway.
 */

export type Extracted = { ok: true; value: unknown } | { ok: false; error: string };

/** Find the first balanced JSON object in a reply, tolerating code fences and prose around it. */
export function extractJson(reply: string): Extracted {
  const text = reply.replace(/```(?:json)?/gi, '').trim();
  const start = text.indexOf('{');
  if (start < 0) return { ok: false, error: 'the reply contains no JSON object' };
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') inString = true;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          return { ok: true, value: JSON.parse(candidate) };
        } catch {
          try {
            return { ok: true, value: JSON.parse(candidate.replace(/,\s*([}\]])/g, '$1')) };
          } catch (err) {
            return { ok: false, error: `the JSON object does not parse: ${(err as Error).message}` };
          }
        }
      }
    }
  }
  return { ok: false, error: 'the JSON object is cut off before its closing brace; make the reply shorter' };
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; errors: string };

export function formatIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((i) => `- ${i.path.length ? i.path.join('.') : '(root)'}: ${i.message}`)
    .join('\n');
}

/** Extract and validate in one step. `prepare` lets an agent tidy common slips before validation. */
export function parseReply<T>(reply: string, schema: z.ZodType<T>, prepare?: (raw: unknown) => unknown): Parsed<T> {
  const extracted = extractJson(reply);
  if (!extracted.ok) return { ok: false, errors: `- ${extracted.error}` };
  const result = schema.safeParse(prepare ? prepare(extracted.value) : extracted.value);
  if (!result.success) return { ok: false, errors: formatIssues(result.error) };
  return { ok: true, value: result.data };
}

/** Recursively drop null values, which models often send for optional fields. */
export function dropNulls(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(dropNulls);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) if (v !== null) out[k] = dropNulls(v);
    return out;
  }
  return value;
}

/** Wrap untrusted text in a named delimiter. The text can never close the delimiter itself. */
export function asData(tag: string, text: string): string {
  const safe = text.replace(new RegExp(`</?\\s*${tag}\\s*>`, 'gi'), '');
  return `<${tag}>\n${safe}\n</${tag}>`;
}
