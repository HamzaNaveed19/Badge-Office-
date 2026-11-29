import { fail, ok, readJson, withUser } from '@/lib/db/http';
import { isRunId, isUuid } from '@/lib/db/ids';
import { addBadgeFromRun, deleteRun, getRun, runWasStarted, saveRun } from '@/lib/db/repo';
import { SaveRunSchema, checkRun } from '@/lib/db/run-input';
import { MAX_RUN_BODY_BYTES } from '@/lib/db/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

type Context = { params: Promise<{ id: string }> };

/** GET /api/runs/<id>: one run with its whole state and the company description it ran on. */
export async function GET(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db }) => {
    if (!isRunId(id)) return fail('NOT_FOUND');
    const run = await getRun(db, id);
    return run ? ok({ ...run }) : fail('NOT_FOUND');
  });
}

/**
 * PUT /api/runs/<id>: store a run, or store it again as it moves on. Only a run
 * this user started through /api/run/start can be stored. When the run ended
 * with a signed badge, the badge is added to the registry as well.
 */
export async function PUT(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db, user }) => {
    if (!isRunId(id)) return fail('NOT_FOUND');
    const body = await readJson(request, MAX_RUN_BODY_BYTES);
    if (!body.ok) return body.response;
    const input = SaveRunSchema.safeParse(body.value);
    if (!input.success) return fail('BAD_REQUEST', 'A run is saved as "state", with an optional "workspaceId", "jobId" and "catalog".');

    const started = await runWasStarted(db, id);
    if (!started.started) return fail('NOT_FOUND', 'This run was not started from your account, so it cannot be saved.');

    const checked = checkRun(id, input.data.state, input.data.catalog);
    if (!checked.ok) return fail(checked.tooLarge ? 'TOO_LARGE' : 'BAD_REQUEST', checked.message);

    // The workspace recorded when the run started wins over what the browser says.
    const fromState = checked.state.workspaceId;
    const workspaceId = started.workspaceId ?? input.data.workspaceId ?? (isUuid(fromState) ? fromState : undefined);
    const saved = await saveRun(db, user.id, { state: checked.state, workspaceId, jobId: input.data.jobId, catalog: checked.catalog });
    if (saved === 'conflict') return fail('CONFLICT', 'A run with this id is already stored.');

    if (checked.badge) await addBadgeFromRun(db, user.id, checked.badge, { runId: id, workspaceId, companyName: checked.state.companyName });
    return ok({ run: saved, registered: !!checked.badge });
  });
}

/** DELETE /api/runs/<id>. A badge the run produced stays in the registry. */
export async function DELETE(request: Request, context: Context): Promise<Response> {
  const { id } = await context.params;
  return withUser(request, async ({ db }) => {
    if (!isRunId(id)) return fail('NOT_FOUND');
    return (await deleteRun(db, id)) ? ok({}) : fail('NOT_FOUND');
  });
}
