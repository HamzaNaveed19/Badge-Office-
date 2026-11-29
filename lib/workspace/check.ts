import { dataWarnings, findSecret } from '../guard/input-screen';
import { WORKSPACE_LIMITS, parseWorkspaceFile, type Workspace } from './schema';

/**
 * The checks a visitor's own workspace file passes before a run uses it. The
 * browser runs them to show problems at once; the server runs them again on
 * every request that carries the file, and never trusts the browser's answer.
 */

/** What the server answers when a file arrives without the confirmation in MADE_UP_STATEMENT. */
export const MADE_UP_MISSING = 'Confirm that the file holds only made-up or public data, then start the run again.';

export type CheckedFile = { ok: true; workspace: Workspace; warnings: string[] } | { ok: false; errors: string[] };

export function checkWorkspaceFile(file: unknown): CheckedFile {
  let raw: string;
  try {
    raw = JSON.stringify(file) ?? '';
  } catch {
    return { ok: false, errors: ['The file could not be read.'] };
  }
  if (new TextEncoder().encode(raw).length > WORKSPACE_LIMITS.fileBytes) {
    return { ok: false, errors: [`The file is larger than ${(WORKSPACE_LIMITS.fileBytes / 1_000_000).toFixed(1)} MB. A few dozen sample records per collection are enough for a rehearsal.`] };
  }
  const secret = findSecret(raw);
  if (secret) return { ok: false, errors: [`The file looks like it contains ${secret}. Remove it and try again. A workspace file should hold sample records only, never credentials.`] };
  const parsed = parseWorkspaceFile(file);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  // A warning, not a refusal: a pattern cannot tell a made-up address from a real one, but it can make a person look again.
  const real = dataWarnings(raw).map((w) => `Somewhere in the file: ${w[0].toLowerCase()}${w.slice(1)} Check the records before you run an agent on them.`);
  return { ok: true, workspace: parsed.workspace, warnings: [...real, ...parsed.warnings] };
}
