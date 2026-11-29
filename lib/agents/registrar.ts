import { z } from 'zod';
import type { JobSpec } from '../badge/job';
import { assembleOwners, modelOwnerRoleOf, systemsOf } from '../badge/owners';
import type { Grant } from '../badge/schema';
import { ownerOf, type Catalog } from '../catalog/schema';
import { asData, dropNulls } from '../llm/json';
import { REGISTRAR_SYSTEM, REGISTRAR_VERSION } from './prompts/registrar';
import type { RegistrarOutput } from './protocol';
import { agentActor, runAgent, type AgentCtx } from './runner';

/**
 * Registrar: proposes owners and flags gaps. The model chooses roles; code
 * resolves every name from the directory, so no name is ever invented. The
 * risk owner is never filled: the output schema forbids the field (FR-312).
 */

export const RegistrarSchema = z.strictObject({
  processOwnerRole: z.string().min(1).max(80),
  modelOwnerRole: z.string().min(1).max(80),
  gaps: z.array(z.string().max(200)).max(10).default([]),
  note: z.string().max(300).default(''),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

export async function runRegistrar(grants: readonly Grant[], jobSpec: JobSpec, catalog: Catalog, ctx: AgentCtx): Promise<{ output: RegistrarOutput; degraded: boolean }> {
  const systems = systemsOf(grants);
  const lookups: RegistrarOutput['lookups'] = [];
  for (const id of systems) {
    const system = catalog.systems.find((s) => s.id === id);
    lookups.push({ tool: 'lookup_owner', arg: id, result: system ? `owner role: ${system.ownerRole}; data owner role: ${system.dataOwnerRole}` : 'no owner on record' });
  }
  const roles = new Set<string>();
  for (const id of systems) {
    const system = catalog.systems.find((s) => s.id === id);
    if (system) [system.ownerRole, system.dataOwnerRole].forEach((r) => roles.add(r));
  }
  for (const g of grants) if (g.reviewerRole) roles.add(g.reviewerRole);
  const aiRole = modelOwnerRoleOf(catalog);
  if (aiRole) roles.add(aiRole);
  for (const role of roles) lookups.push({ tool: 'lookup_role', arg: role, result: ownerOf(catalog, role) ?? 'no person on record' });
  for (const l of lookups) {
    ctx.entries.push({ ts: new Date(ctx.now()).toISOString(), kind: 'tool_call', actor: agentActor('registrar'), toolCall: { op: l.tool, params: { arg: l.arg } }, output: { summary: `${l.tool}(${l.arg}) -> ${l.result}`, full: l.result }, station: 4 });
  }

  const directory = catalog.directory.map((d) => `${d.role}: ${d.name}`).join('\n');
  const usage = systems.map((s) => `${s}: ${grants.filter((g) => g.op.startsWith(`${s}.`)).length} grants`).join(', ');
  const run = await runAgent(
    { id: 'registrar', version: REGISTRAR_VERSION, system: REGISTRAR_SYSTEM, maxTokens: 1000, schema: RegistrarSchema, prepare: dropNulls },
    `${asData('lookups', lookups.map((l) => `${l.tool}(${l.arg}) -> ${l.result}`).join('\n'))}\n${asData('directory', directory)}\nAgent: ${jobSpec.agentName}. ${jobSpec.purpose}\nGrants per system: ${usage}`,
    ctx,
    {
      inputSummary: `Directory lookups for ${systems.join(', ')}`,
      summarize: (o) => `Process owner role ${o.processOwnerRole}; model owner role ${o.modelOwnerRole}; ${o.gaps.length} gaps flagged`,
      retrievedContext: lookups.slice(0, 8).map((l) => ({ source: l.tool, ref: l.arg, excerpt: l.result })),
      fallback: () => ({ processOwnerRole: catalog.systems.find((s) => s.id === systems[0])?.ownerRole ?? '', modelOwnerRole: modelOwnerRoleOf(catalog) ?? '', gaps: [], note: 'Owners taken straight from the directory' }),
    },
  );
  const owners = assembleOwners(catalog, grants, run.output);
  return { output: { owners, lookups, note: run.output.note }, degraded: run.degraded };
}
