/**
 * Input screening (FR-1003). Free text is limited in length and rejected when
 * it looks like it contains a secret. Pure: used by the server to enforce and
 * by the browser to warn before sending.
 */

export const MIN_JOB_CHARS = 20;
export const MAX_JOB_CHARS = 600;
export const MAX_STACK_CHARS = 1500;

const SECRET_PATTERNS: { name: string; re: RegExp }[] = [
  { name: 'an API key', re: /\b(?:sk|pk|rk|gsk|xai|ghp|gho|ghs|ghu|glpat|xox[abprs])[-_][A-Za-z0-9_\-]{16,}/ },
  { name: 'an AWS access key', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'a Google API key', re: /\bAIza[0-9A-Za-z_\-]{30,}\b/ },
  { name: 'a private key', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: 'a bearer token', re: /\bBearer\s+[A-Za-z0-9._\-]{20,}/i },
  { name: 'a JSON web token', re: /\beyJ[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{10,}\.[A-Za-z0-9_\-]{6,}/ },
  { name: 'a password', re: /\b(?:password|passwd|pwd|secret|api[_-]?key|token)\s*[:=]\s*["']?[^\s"']{6,}/i },
  { name: 'a connection string', re: /\b[a-z][a-z0-9+.\-]*:\/\/[^\s:@/]+:[^\s:@/]+@[^\s/]+/i },
];

export type Screened = { ok: true; text: string; warnings: string[] } | { ok: false; reason: string };

export function findSecret(text: string): string | undefined {
  return SECRET_PATTERNS.find((p) => p.re.test(text))?.name;
}

/** Things that suggest real data was typed in. A warning only: the text is still accepted. */
export function dataWarnings(text: string): string[] {
  const warnings: string[] = [];
  // An address on a made-up domain (anything under .example) is fine. Only the address's own domain is looked at:
  // a made-up address elsewhere in the text must not hide a real one.
  if (/[A-Z0-9._%+-]+@(?![A-Z0-9.-]*\.example\b)[A-Z0-9.-]+\.[A-Z]{2,}/i.test(text)) warnings.push('This looks like a real email address. Use made-up data only.');
  if (/\b(?:\d[ -]?){13,16}\b/.test(text)) warnings.push('This looks like a card or account number. Use made-up data only.');
  return warnings;
}

export function screenText(input: unknown, opts: { min?: number; max?: number; label?: string } = {}): Screened {
  const { min = MIN_JOB_CHARS, max = MAX_JOB_CHARS, label = 'The description' } = opts;
  if (typeof input !== 'string') return { ok: false, reason: `${label} is missing.` };
  const text = input.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').trim();
  if (text.length < min) return { ok: false, reason: `${label} is too short. Write at least ${min} characters.` };
  if (text.length > max) return { ok: false, reason: `${label} is too long. Keep it under ${max} characters.` };
  const secret = findSecret(text);
  if (secret) return { ok: false, reason: `${label} looks like it contains ${secret}. Remove it and try again.` };
  return { ok: true, text, warnings: dataWarnings(text) };
}
