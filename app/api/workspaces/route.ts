import { z } from 'zod';
import { fail, ok, readJson, withUser } from '@/lib/db/http';
import { countWorkspaces, insertWorkspace, listWorkspaces } from '@/lib/db/repo';
import { MAX_WORKSPACES_PER_USER } from '@/lib/db/types';
import { ConfirmedSchema, MADE_UP_MISSING, NameSchema, WORKSPACE_BODY_BYTES, checkWorkspaceFile } from '@/lib/db/workspace-input';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const CreateSchema = z.strictObject({
  file: z.unknown(),
  /** The uploader's confirmation that the file holds only made-up or public data. Required. */
  madeUp: z.boolean().optional(),
  name: NameSchema.optional(),
  /** 'built' marks a workspace whose tool classifications still need a person to confirm them. */
  source: z.enum(['upload', 'built']).optional(),
  confirmed: ConfirmedSchema.optional(),
});

/** GET /api/workspaces: the signed-in user's workspaces, newest first, without their contents. */
export async function GET(request: Request): Promise<Response> {
  return withUser(request, async ({ db }) => ok({ workspaces: await listWorkspaces(db) }));
}

/** POST /api/workspaces: check an uploaded workspace file and store it. */
export async function POST(request: Request): Promise<Response> {
  return withUser(request, async ({ db, user }) => {
    const body = await readJson(request, WORKSPACE_BODY_BYTES);
    if (!body.ok) return body.response;
    const input = CreateSchema.safeParse(body.value);
    if (!input.success || input.data.file === undefined) return fail('BAD_REQUEST', 'Send the workspace file as "file".');
    // Nothing is stored without the confirmation, whatever the file holds.
    if (input.data.madeUp !== true) return fail('BAD_REQUEST', 'The file was not accepted.', { errors: [MADE_UP_MISSING] });

    const checked = checkWorkspaceFile(input.data.file);
    if (!checked.ok) return fail(checked.tooLarge ? 'TOO_LARGE' : 'BAD_REQUEST', 'The file was not accepted.', { errors: checked.errors });

    if ((await countWorkspaces(db)) >= MAX_WORKSPACES_PER_USER) {
      return fail('LIMIT_REACHED', `You can keep ${MAX_WORKSPACES_PER_USER} workspaces. Delete one you no longer need, then upload again.`);
    }
    const workspace = await insertWorkspace(db, user.id, {
      name: input.data.name ?? checked.workspace.catalog.company.name,
      source: input.data.source ?? 'upload',
      workspace: checked.workspace,
      confirmed: input.data.confirmed ?? [],
    });
    return ok({ workspace, warnings: checked.warnings }, 201);
  });
}
