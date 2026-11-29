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

/**
 * The same API for a run on a visitor's own company. The server stores
 * nothing, so the file goes with the start request and with every step. Only
 * call it once the visitor has confirmed the file holds made-up or public data.
 */
export function carryingApi(file: unknown): AgentApi {
  return {
    async start(input, signal) {
      return (await post('/api/run/start', { ...input, workspace: file, madeUp: true }, signal)) as { ok: true; output: StartOutput } | { ok: false; error: ApiError };
    },
    async call(route, request, signal) {
      return (await post(`/api/agents/${route}`, { ...request, workspace: file }, signal)) as AgentResponse<never>;
    },
  };
}
