import { z } from 'zod';
import { fail, ok, readJson, withUser } from '@/lib/db/http';
import { deleteWorkspace, getWorkspaceRow, toWorkspaceDetail, updateWorkspace } from '@/lib/db/repo';
import { ConfirmedSchema, MADE_UP_MISSING, NameSchema, WORKSPACE_BODY_BYTES, checkWorkspaceFile } from '@/lib/db/workspace-input';
import { parseWorkspaceFile } from '@/lib/workspace/schema';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

const PatchSchema = z.strictObject({
  name: NameSchema.optional(),
  file: z.unknown().optional(),
  /** Required with `file`: the uploader's confirmation that it holds only made-up or public data. */
  madeUp: z.boolean().optional(),
  confirmed: ConfirmedSchema.optional(),
});

/** GET /api/workspaces/<id>: one workspace with its file, for the run screen and the workspace page. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db }) => {
    const row = await getWorkspaceRow(db, id);
    if (!row) return fail('NOT_FOUND');
    const parsed = parseWorkspaceFile(row.content);
    const warnings = parsed.ok ? parsed.warnings : ['This workspace no longer passes the checks. Upload its file again.', ...parsed.errors];
    return ok({ workspace: toWorkspaceDetail(row, warnings) });
  });
}

/** PATCH /api/workspaces/<id>: rename, replace the file, or record which tool classifications a person confirmed. */
export async function PATCH(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db }) => {
    const body = await readJson(request, WORKSPACE_BODY_BYTES);
    if (!body.ok) return body.response;
    const input = PatchSchema.safeParse(body.value);
    if (!input.success) return fail('BAD_REQUEST', 'A workspace can change its name, its file or its confirmed tools.');

    const row = await getWorkspaceRow(db, id);
    if (!row) return fail('NOT_FOUND');
    const current = parseWorkspaceFile(row.content);

    let next;
    let warnings: string[] = current.ok ? current.warnings : [];
    if (input.data.file !== undefined) {
      if (input.data.madeUp !== true) return fail('BAD_REQUEST', 'The file was not accepted.', { errors: [MADE_UP_MISSING] });
      const checked = checkWorkspaceFile(input.data.file);
      if (!checked.ok) return fail(checked.tooLarge ? 'TOO_LARGE' : 'BAD_REQUEST', 'The file was not accepted.', { errors: checked.errors });
      next = checked.workspace;
      warnings = checked.warnings;
    }
    const workspace = next ?? (current.ok ? current.workspace : undefined);
    if (!workspace) return fail('BAD_REQUEST', 'This workspace no longer passes the checks. Upload its file again.', { errors: current.ok ? [] : current.errors });

    const updated = await updateWorkspace(db, id, {
      ...(input.data.name !== undefined ? { name: input.data.name } : {}),
      source: row.source,
      ...(next ? { workspace: next } : {}),
      ...(input.data.confirmed !== undefined ? { confirmed: input.data.confirmed } : {}),
      current: { workspace, confirmed: Array.isArray(row.confirmed) ? row.confirmed : [] },
    });
    if (!updated) return fail('NOT_FOUND');
    return ok({ workspace: updated, warnings });
  });
}

/** DELETE /api/workspaces/<id>. Runs and badges made on it are kept; they lose only the link. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db }) => ((await deleteWorkspace(db, id)) ? ok({}) : fail('NOT_FOUND')));
}
