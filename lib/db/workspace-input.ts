import { z } from 'zod';
import { dataWarnings, findSecret } from '../guard/input-screen';
import { WORKSPACE_LIMITS, parseWorkspaceFile, type Workspace } from '../workspace/schema';

/** Checks every uploaded or edited workspace file passes before it is stored. */

export const WORKSPACE_BODY_BYTES = WORKSPACE_LIMITS.fileBytes + 20_000;

export const NameSchema = z.string().trim().min(1).max(120);
export const ConfirmedSchema = z.array(z.string().max(120)).max(200);

/** What the routes answer when a file arrives without the confirmation in MADE_UP_STATEMENT (lib/workspace/schema). */
export const MADE_UP_MISSING = 'Confirm that the file holds only made-up or public data, then upload it again.';

export type CheckedFile = { ok: true; workspace: Workspace; warnings: string[] } | { ok: false; errors: string[]; tooLarge?: boolean };

export function checkWorkspaceFile(file: unknown): CheckedFile {
  let raw: string;
  try {
    raw = JSON.stringify(file) ?? '';
  } catch {
    return { ok: false, errors: ['The file could not be read.'] };
  }
  if (Buffer.byteLength(raw, 'utf8') > WORKSPACE_LIMITS.fileBytes) {
    return { ok: false, tooLarge: true, errors: [`The file is larger than ${(WORKSPACE_LIMITS.fileBytes / 1_000_000).toFixed(1)} MB. A few dozen sample records per collection are enough for a rehearsal.`] };
  }
  const secret = findSecret(raw);
  if (secret) return { ok: false, errors: [`The file looks like it contains ${secret}. Remove it and upload the file again. A workspace file should hold sample records only, never credentials.`] };
  const parsed = parseWorkspaceFile(file);
  if (!parsed.ok) return { ok: false, errors: parsed.errors };
  // The same signs of real data that the job box warns about, looked for in the whole file. A warning, not a refusal:
  // a pattern cannot tell a made-up address from a real one, but it can make a person look again.
  const real = dataWarnings(raw).map((w) => `Somewhere in the file: ${w[0].toLowerCase()}${w.slice(1)} Check the records before you run an agent on them.`);
  return { ok: true, workspace: parsed.workspace, warnings: [...real, ...parsed.warnings] };
}
