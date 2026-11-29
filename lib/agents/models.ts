import type { ModelTier } from '../llm/provider';
import type { AgentId } from './protocol';

/**
 * Which model each agent asks for. Agents that reason over a job, plan a
 * sequence of tool calls or judge evidence get the strong model. Agents whose
 * step is short and tightly bounded by code get the fast one: their output is
 * checked, and corrected where needed, by the same code either way.
 *
 * The fast tier only takes effect when the deployment names a fast model
 * (LITELLM_MODEL_FAST). With one model, every agent uses it.
 */
export const AGENT_TIER: Record<AgentId, ModelTier> = {
  // Reads a job in plain English and maps it to the company's tools.
  recruiter: 'strong',
  // Writes the badge and rewrites it from the test's findings.
  provisioner: 'strong',
  // Plan and act over several turns in the sandbox.
  trainee: 'strong',
  rogue_twin: 'strong',
  // Weighs the evidence and must cite it.
  auditor: 'strong',
  // Code sets the minimum lane; the agent may only raise it.
  lane_marshal: 'fast',
  // Looks owners up in the directory; code fills every name.
  registrar: 'fast',
  // Writes a handful of test cases from the records.
  dispatcher: 'fast',
  // Labels tools; a person confirms every label.
  catalog_builder: 'fast',
};
