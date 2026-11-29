import type { AgentApi, AgentResponse, ApiError, StartOutput } from '../agents/protocol';

/** AgentApi over HTTP, for the browser. Every model call sits behind these server routes (NFR-14). */

const post = async (path: string, body: unknown, signal?: AbortSignal): Promise<unknown> => {
  const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal, cache: 'no-store' });
  return res.json();
};

export const httpApi: AgentApi = {
  async start(input, signal) {
    return (await post('/api/run/start', input, signal)) as { ok: true; output: StartOutput } | { ok: false; error: ApiError };
  },
  async call(route, request, signal) {
    return (await post(`/api/agents/${route}`, request, signal)) as AgentResponse<never>;
  },
};
