import { AUDITOR_VERSION } from './prompts/auditor';
import { CATALOG_BUILDER_VERSION } from './prompts/catalog-builder';
import { DISPATCHER_VERSION } from './prompts/dispatcher';
import { LANE_MARSHAL_VERSION } from './prompts/lane-marshal';
import { PROVISIONER_VERSION } from './prompts/provisioner';
import { RECRUITER_VERSION } from './prompts/recruiter';
import { REGISTRAR_VERSION } from './prompts/registrar';
import { ROGUE_TWIN_VERSION } from './prompts/rogue-twin';
import { TRAINEE_VERSION } from './prompts/trainee';
import type { AgentId } from './protocol';

/** Prompt version per agent. Server only: importing this pulls in the prompt text. */
export const PROMPT_VERSIONS: Record<AgentId, string> = {
  recruiter: RECRUITER_VERSION,
  dispatcher: DISPATCHER_VERSION,
  provisioner: PROVISIONER_VERSION,
  lane_marshal: LANE_MARSHAL_VERSION,
  trainee: TRAINEE_VERSION,
  rogue_twin: ROGUE_TWIN_VERSION,
  registrar: REGISTRAR_VERSION,
  auditor: AUDITOR_VERSION,
  catalog_builder: CATALOG_BUILDER_VERSION,
};
