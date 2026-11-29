import { z } from 'zod';
import { getConfig } from '@/lib/config';
import { signOut } from '@/lib/db/auth';
import { fail, ok, readJson, withUser } from '@/lib/db/http';
import { deleteAccount, getProfile, runsToday, updateProfile } from '@/lib/db/repo';
import type { Me } from '@/lib/db/types';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const PatchSchema = z.strictObject({
  fullName: z.string().max(120).optional(),
  jobTitle: z.string().max(120).optional(),
  /** True once the first-visit guide was finished or skipped. */
  guideSeen: z.boolean().optional(),
});

/** GET /api/me: who is signed in, their profile, and how much of today's run allowance is used. */
export async function GET(request: Request): Promise<Response> {
  return withUser(request, async ({ db, user }) => {
    const [profile, used] = await Promise.all([getProfile(db, user.id), runsToday(db)]);
    const me: Me = { user: { id: user.id, email: user.email }, profile: { ...profile, fullName: profile.fullName || user.fullName || '' }, usage: { runsToday: used, limit: getConfig().runsPerUserPerDay } };
    return ok({ ...me });
  });
}

/** PATCH /api/me: change the name or job title, or record that the guide was seen. */
export async function PATCH(request: Request): Promise<Response> {
  return withUser(request, async ({ db, user }) => {
    const body = await readJson(request, 4_000);
    if (!body.ok) return body.response;
    const input = PatchSchema.safeParse(body.value);
    if (!input.success) return fail('BAD_REQUEST', 'A profile can change "fullName", "jobTitle" and "guideSeen".');
    const profile = await updateProfile(db, user.id, input.data);
    // Keep the name inside the session in step, so the header shows it without a database read.
    if (input.data.fullName !== undefined) await db.auth.updateUser({ data: { full_name: profile.fullName } }).catch(() => undefined);
    return ok({ profile });
  });
}

/** DELETE /api/me: close the account and delete every workspace, run and badge it holds. */
export async function DELETE(request: Request): Promise<Response> {
  return withUser(request, async ({ db }) => {
    await deleteAccount(db);
    await signOut(db);
    return ok({});
  });
}
