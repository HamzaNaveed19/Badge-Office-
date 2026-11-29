import { z } from 'zod';
import { minimumLane, raiseLane } from '../badge/baseline';
import { LANES, type Grant, type Lane } from '../badge/schema';
import { findOp, type Catalog } from '../catalog/schema';
import { asData, dropNulls } from '../llm/json';
import { LANE_MARSHAL_SYSTEM, LANE_MARSHAL_VERSION } from './prompts/lane-marshal';
import type { LaneDecision, LaneMarshalInput, LaneMarshalOutput } from './protocol';
import { runAgent, type AgentCtx } from './runner';

/**
 * Lane Marshal: places each grant in a lane and names the reviewer role. It
 * may raise a lane above the code's minimum and never lower it (FR-309): code
 * takes the higher of the minimum, the Provisioner's lane and the model's.
 */

const LanesSchema = z.object({
  lanes: z.array(z.object({ grantId: z.string(), lane: z.enum(LANES), reviewerRole: z.string().max(80).optional(), reason: z.string().max(200).default('') })).max(60),
  confidence: z.enum(['low', 'medium', 'high']).optional(),
});

/** The lane code insists on for a grant, whatever a model says. */
export function floorLane(grant: Grant, catalog: Catalog): Lane {
  const op = findOp(catalog, grant.op);
  return raiseLane(op ? minimumLane(op) : 'review', grant.lane);
}

/** Combine the model's choices with the code minimum. Exported for the unit test of FR-309. */
export function settleLanes(grants: readonly Grant[], proposed: readonly { grantId: string; lane: Lane; reviewerRole?: string; reason: string }[], catalog: Catalog, all: readonly Grant[] = grants): LaneDecision[] {
  const roles = new Set(catalog.directory.map((d) => d.role));
  return grants.map((g) => {
    const minimum = floorLane(g, catalog);
    const said = proposed.find((p) => p.grantId === g.id);
    // The fast tier of a two-tier grant stays fast: its review-lane sibling already covers the larger cases.
    const tiered = minimum === 'fast' && all.some((other) => other.id !== g.id && other.op === g.op && other.lane === 'review');
    const lane = tiered ? 'fast' : raiseLane(minimum, said?.lane ?? minimum);
    const ownerRole = catalog.systems.find((s) => s.id === g.op.split('.')[0])?.ownerRole;
    const reviewerRole = lane === 'review' ? (said?.reviewerRole && roles.has(said.reviewerRole) ? said.reviewerRole : g.reviewerRole ?? ownerRole) : undefined;
    const reason = said && said.lane === lane ? said.reason : tiered && said?.lane === 'review' ? 'Kept fast: a review-lane grant already covers the larger cases' : lane === 'review' && said?.lane === 'fast' ? 'Kept in review: code does not allow a lower lane' : said?.reason ?? "Code's minimum lane";
    return { grantId: g.id, lane, minimum, ...(reviewerRole ? { reviewerRole } : {}), reason };
  });
}

export async function runLaneMarshal(input: LaneMarshalInput, catalog: Catalog, ctx: AgentCtx): Promise<{ output: LaneMarshalOutput; degraded: boolean }> {
  const scope = input.onlyGrantIds ? input.grants.filter((g) => input.onlyGrantIds!.includes(g.id)) : input.grants;
  const lines = scope
    .map((g) => {
      const op = findOp(catalog, g.op);
      const flags = op ? [op.class, op.sensitivity, op.reversible ? '' : 'irreversible', op.external ? 'external' : '', op.bulk ? 'bulk' : ''].filter(Boolean).join(' ') : 'unknown';
      return `${g.id} ${g.op} [${flags}] lane=${g.lane} minimum=${floorLane(g, catalog)} limits=${JSON.stringify(g.constraints)} why="${g.rationale}"`;
    })
    .join('\n');
  const roles = [...new Set(catalog.systems.map((s) => s.ownerRole))].join(', ');

  const run = await runAgent(
    { id: 'lane_marshal', version: LANE_MARSHAL_VERSION, system: LANE_MARSHAL_SYSTEM, maxTokens: 1600, schema: LanesSchema, prepare: dropNulls },
    `${asData('grants', lines)}\n${asData('roles', roles)}\nAgent: ${input.jobSpec.agentName}. ${input.jobSpec.purpose}`,
    ctx,
    {
      inputSummary: `Place ${scope.length} grants in lanes`,
      summarize: (o) => `${o.lanes.filter((l) => l.lane === 'review').length} of ${o.lanes.length} grants placed in the review lane`,
      fallback: () => ({ lanes: [] }),
    },
  );
  return { output: { lanes: settleLanes(scope, run.output.lanes, catalog, input.grants) }, degraded: run.degraded };
}
