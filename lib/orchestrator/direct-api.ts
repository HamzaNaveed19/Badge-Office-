import type { AgentApi } from '../agents/protocol';
import type { BadgeOfficeServer } from '../agents/server';
import type { Session } from '../agents/session';

/**
 * AgentApi that calls the server functions in-process. Used by scripts and
 * tests. Everything is passed through JSON, exactly as HTTP would, so a value
 * that cannot be serialised fails here too.
 */
const wire = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

export function directApi(server: BadgeOfficeServer, session: Session, address = 'local'): AgentApi {
  return {
    async start(input) {
      const res = await server.start(wire(input), { session, address });
      return wire(res.body);
    },
    async call(route, request, signal) {
      const res = await server.agent(route, wire(request), { session, signal });
      return wire(res.body) as never;
    },
  };
}
