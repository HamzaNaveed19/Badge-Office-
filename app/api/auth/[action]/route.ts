import { z } from 'zod';
import { changePassword, requestPasswordReset, signIn, signOut, signUp, type AuthResult } from '@/lib/db/auth';
import { clientAddress, fail, ok, readJson, sameOrigin } from '@/lib/db/http';
import { createDb } from '@/lib/db/server';
import { authThrottle } from '@/lib/db/throttle';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/**
 * POST /api/auth/sign-in | sign-up | sign-out | forgot-password | reset-password
 *
 * The same sign-in functions the pages' forms use, as JSON, for scripts and
 * other clients. The session lives in an HttpOnly cookie set on the response.
 */

const Body = z.looseObject({ name: z.unknown().optional(), email: z.unknown().optional(), password: z.unknown().optional() });

const answer = (result: AuthResult): Response => (result.ok ? ok({ ...(result.confirm ? { confirm: true } : {}) }) : fail('BAD_REQUEST', result.message));

export async function POST(request: Request, context: { params: Promise<{ action: string }> }): Promise<Response> {
  const { action } = await context.params;
  try {
    if (!sameOrigin(request)) return fail('FORBIDDEN');
    const db = await createDb();
    if (!db) return fail('NO_DATABASE');

    if (action === 'sign-out') {
      await signOut(db);
      return ok({});
    }
    if (!['sign-in', 'sign-up', 'forgot-password', 'reset-password'].includes(action)) return fail('NOT_FOUND', 'Unknown sign-in action.');
    if (!authThrottle().take(clientAddress(request))) return fail('RATE_LIMITED');

    const body = await readJson(request, 4_000);
    if (!body.ok) return body.response;
    const input = Body.safeParse(body.value);
    if (!input.success) return fail('BAD_REQUEST');

    if (action === 'sign-in') return answer(await signIn(db, { email: input.data.email, password: input.data.password }));
    if (action === 'sign-up') return answer(await signUp(db, { name: input.data.name, email: input.data.email, password: input.data.password }));
    if (action === 'forgot-password') return answer(await requestPasswordReset(db, { email: input.data.email }));
    return answer(await changePassword(db, { password: input.data.password }));
  } catch (err) {
    console.error(`[auth ${action}] unexpected error:`, (err as Error)?.message);
    return fail('SERVER_ERROR');
  }
}
