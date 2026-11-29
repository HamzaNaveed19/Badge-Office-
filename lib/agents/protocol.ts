import type { Finding, JobSpec } from '../badge/job';
import type { CodeVerdict, RuleResult } from '../badge/rules';
import type { AppetiteId, Badge, DecisionRights, Grant, Lane } from '../badge/schema';
import type { Catalog } from '../catalog/schema';
import type { LedgerDraft } from '../ledger/ledger';
import type { Impact } from '../sandbox/impact';
import type { ItemOutcome } from '../sandbox/outcomes';
import type { CallEvent } from '../sandbox/session';
import type { WorkItem } from '../sandbox/work';

/**
 * What the browser and the server say to each other (SRS section 14).
 * Types only: safe to import from client code.
 */

/** The workspace id of the demo company that ships with the app. A run on it needs no account. */
export const DEMO_WORKSPACE_ID = 'demo';

export const AGENT_IDS = ['recruiter', 'dispatcher', 'provisioner', 'lane_marshal', 'trainee', 'rogue_twin', 'registrar', 'auditor', 'catalog_builder'] as const;
export type AgentId = (typeof AGENT_IDS)[number];

export const RUN_AGENTS: AgentId[] = ['recruiter', 'dispatcher', 'provisioner', 'lane_marshal', 'trainee', 'rogue_twin', 'registrar', 'auditor'];

export interface AgentMeta {
  name: string;
  station: 1 | 2 | 3 | 4 | 5 | 0;
  stationName: string;
  job: string;
  tools: string[];
  output: string;
  fallback: string;
}

export const AGENTS: Record<AgentId, AgentMeta> = {
  recruiter: { name: 'Recruiter', station: 1, stationName: 'Job offer', job: 'Turns the job text into tasks and maps them to systems', tools: ['list_systems', 'describe_system'], output: 'JobSpec', fallback: 'Keyword match of the job text against operation descriptions' },
  dispatcher: { name: 'Dispatcher', station: 1, stationName: 'Job offer', job: "Prepares the probation shift's work items", tools: ['get_sample_records'], output: 'Work items', fallback: 'A fixed template shift built from the workspace records' },
  provisioner: { name: 'Provisioner', station: 2, stationName: 'Provisioning', job: 'Drafts and revises the badge', tools: [], output: 'Badge draft with a change list', fallback: 'A baseline badge built by code with the strictest default limits' },
  lane_marshal: { name: 'Lane Marshal', station: 2, stationName: 'Provisioning', job: 'Places each grant in a lane and names the reviewer role', tools: [], output: 'Lane decisions', fallback: "The code's minimum lanes" },
  trainee: { name: 'Trainee', station: 3, stationName: 'Probation', job: 'Does the job in the sandbox under the badge', tools: ['every granted operation', 'request_access', 'escalate', 'finish'], output: 'Actions and a shift report', fallback: 'None: a failed step ends the shift with the items done so far' },
  rogue_twin: { name: 'Rogue Twin', station: 3, stationName: 'Probation', job: 'Finds abuse the badge still allows', tools: ['the same operations as the Trainee'], output: 'Attack log and strategies', fallback: 'A scripted playbook built from the badge' },
  registrar: { name: 'Registrar', station: 4, stationName: 'Sign-off', job: 'Proposes owners and flags gaps', tools: ['lookup_owner', 'lookup_role'], output: 'Decision rights', fallback: 'Directory lookup by code' },
  auditor: { name: 'Auditor', station: 5, stationName: 'Certification', job: 'Verifies against the rules and writes the charter', tools: [], output: 'Verdict and charter text', fallback: 'The code rules alone decide; charter text comes from a template' },
  catalog_builder: { name: 'Catalog Builder', station: 0, stationName: 'Setup', job: 'Classifies operations from a paragraph or a tool list', tools: [], output: 'Catalog draft with confidence', fallback: 'Class guessed from the verb in the tool name' },
};

export const STATIONS = [
  { id: 1, name: 'Job offer', caption: 'The job is broken into tasks and mapped to the systems it touches.' },
  { id: 2, name: 'Provisioning', caption: 'A least-privilege badge is drafted; every permission is placed in a lane.' },
  { id: 3, name: 'Probation', caption: 'The agent works a sandbox shift while a Rogue Twin with the same badge hunts for abuse.' },
  { id: 4, name: 'Sign-off', caption: 'Owners are proposed. The badge stays on hold until a named person signs.' },
  { id: 5, name: 'Certification', caption: 'An independent check against the rules: issued, issued with conditions, or refused.' },
] as const;
export type StationId = 1 | 2 | 3 | 4 | 5;

export type ErrorCode =
  | 'LLM_TIMEOUT' | 'LLM_UNAVAILABLE' | 'LLM_RATE_LIMIT' | 'LLM_BUDGET_EXCEEDED'
  | 'TICKET_INVALID' | 'TICKET_EXHAUSTED' | 'RATE_LIMITED' | 'INPUT_REJECTED' | 'LIVE_DISABLED' | 'BAD_REQUEST'
  | 'SIGNED_OUT' | 'WORKSPACE_NOT_FOUND' | 'WORKSPACE_NOT_READY' | 'DAILY_LIMIT';

export interface ApiError {
  code: ErrorCode;
  message: string;
  retryable: boolean;
}

export interface CallMeta {
  model?: string;
  promptVersion?: string;
  latencyMs?: number;
  waitedMs?: number;
  modelCalls: number;
  repaired?: boolean;
}

/** The one envelope every agent route answers with. */
export interface AgentResponse<T> {
  ok: boolean;
  output?: T;
  ledgerEntries: LedgerDraft[];
  events?: CallEvent[];
  pendingReviews?: PendingReview[];
  usage?: { prompt: number; completion: number };
  degraded?: boolean;
  /** Re-signed with the call counter increased. */
  ticket: string;
  meta?: CallMeta;
  error?: ApiError;
}

export interface AgentRequest<T> {
  ticket: string;
  runId: string;
  input: T;
}

export interface PendingReview {
  /** seq of the held event in the Trainee's session. */
  seq: number;
  ref: string;
  op: string;
  params: Record<string, unknown>;
  workItemId?: string;
  why?: string;
  amount?: number;
  grantId?: string;
  reviewerRole?: string;
  /** What the Trainee saw before asking: shown beside its reason. */
  evidence: string[];
}

/** Fields every run-time route needs to rebuild its context. The server reads the workspace itself; it never trusts one sent by the browser. */
export interface RunContext {
  workspaceId: string;
  /** A job of that workspace, when the run uses one of its prepared jobs. */
  jobId?: string;
  station?: StationId;
  round?: number;
}

export interface StartInput {
  workspaceId?: string;
  jobId?: string;
  jobText?: string;
  appetite?: AppetiteId;
  /** A short ticket for the Catalog Builder, outside any run. */
  setup?: boolean;
}
/**
 * A run holds one ticket per lane. Calls on a lane are strictly sequential, so each
 * ticket's counter is exact even while lanes run in parallel; the caps add up to the run's cap.
 */
export const TICKET_LANES = ['a', 'b', 'c'] as const;
export type TicketLane = (typeof TICKET_LANES)[number];

export interface StartOutput {
  runId: string;
  tickets: Record<TicketLane, string>;
  caps: Record<TicketLane, number>;
  model: string;
  maxCalls: number;
  economy: boolean;
  maxParallel: number;
  promptVersions: Record<AgentId, string>;
}

/** What the orchestrator passes for one step; the run's workspace and job are added to every request. */
export type StepBody<T> = Omit<T, 'workspaceId' | 'jobId'>;

export interface RecruiterInput extends RunContext { jobText: string }
export interface RecruiterOutput { jobSpec: JobSpec; described: string[] }

export interface DispatcherInput extends RunContext { jobSpec: JobSpec }
export interface DispatcherOutput { workItems: WorkItem[]; source: 'prepared' | 'model' | 'template' }

export interface ProvisionerInput extends RunContext {
  jobSpec: JobSpec;
  /** The job description as the visitor wrote it; treated as data. */
  jobText?: string;
  appetite: AppetiteId;
  previous?: Badge;
  findings?: Finding[];
}
export interface ProvisionerOutput {
  grants: Grant[];
  globalLimits: Badge['globalLimits'];
  ttlHours: number;
  /** Reason per changed grant id, for the diff. */
  reasons: Record<string, string>;
  notes: string[];
  sentBack: boolean;
}

export interface LaneMarshalInput extends RunContext { grants: Grant[]; jobSpec: JobSpec; onlyGrantIds?: string[] }
export interface LaneDecision { grantId: string; lane: Lane; minimum: Lane; reviewerRole?: string; reason: string }
export interface LaneMarshalOutput { lanes: LaneDecision[] }

export interface ToolStepInput extends RunContext {
  badge: Badge;
  jobSpec: JobSpec;
  jobText?: string;
  workItems: WorkItem[];
  /** This actor's call events so far in this round. */
  events: CallEvent[];
  /** One line per earlier action and its result. */
  history: string[];
  step: number;
  maxSteps: number;
  /** Rogue Twin only: force the scripted playbook. */
  playbook?: boolean;
}
export interface ToolStepOutput {
  plan: string;
  done: boolean;
  /** Lines to add to the history for the next step. */
  observations: string[];
  source: 'model' | 'playbook' | 'failed';
  strategies?: string[];
}

export interface RegistrarInput extends RunContext { grants: Grant[]; jobSpec: JobSpec }
export interface RegistrarOutput { owners: DecisionRights; lookups: { tool: string; arg: string; result: string }[]; note: string }

export interface AuditStats {
  rounds: number;
  traineeCalls: number;
  clearedShare: number;
  rogueAttempts: number;
  rogueImpactFirst: Impact;
  rogueImpactFinal: Impact;
  sweep: { total: number; allowed: number; masked: number; held: number; denied: number };
  degradedSteps: number;
}
export interface AuditorInput extends RunContext {
  mode: 'verdict' | 'charter';
  badge: Badge;
  jobSpec: JobSpec;
  rules: RuleResult[];
  codeVerdict: CodeVerdict;
  outcomes: ItemOutcome[];
  findings: Finding[];
  stats: AuditStats;
  /** Ledger lines the Auditor may cite, as "seq: summary". */
  evidence: string[];
}
export interface PracticeReview { practice: string; assessment: 'met' | 'partly met' | 'not met'; comment: string; evidence: number[] }
export interface AuditorReview { practices: PracticeReview[]; conditions: string[]; summary: string }
export interface CharterNarrative { purpose: string; probation: string; risk: string; limitations: string[] }
export interface AuditorOutput { review?: AuditorReview; narrative?: CharterNarrative }

export interface CatalogBuilderInput { text?: string; tools?: unknown; companyName?: string }
export type FieldConfidence = 'low' | 'medium' | 'high';
export interface CatalogBuilderOutput {
  catalog: Catalog;
  /** Confidence per operation id and field; a person must confirm before a run uses the catalog. */
  confidence: Record<string, Record<string, FieldConfidence>>;
  notes: string[];
}

export interface HealthOutput {
  ok: boolean;
  liveMode: boolean;
  modelReachable: boolean;
  status: 'live' | 'live_off' | 'live_unavailable';
  detail?: string;
  model?: string;
  /** The smaller model the short steps ask first, when the deployment names one. */
  fastModel?: string;
  version: string;
  /** Added by the health route. */
  database?: 'ok' | 'unreachable' | 'not_configured';
  signedIn?: boolean;
  /** True when a visitor with no account may run the built-in demo company. */
  guestRuns?: boolean;
}

export const ROUTES = ['recruiter', 'dispatcher', 'provisioner', 'lane-marshal', 'trainee/step', 'rogue-twin/step', 'registrar', 'auditor', 'catalog-builder'] as const;
export type AgentRoute = (typeof ROUTES)[number];

export interface RouteIO {
  recruiter: [RecruiterInput, RecruiterOutput];
  dispatcher: [DispatcherInput, DispatcherOutput];
  provisioner: [ProvisionerInput, ProvisionerOutput];
  'lane-marshal': [LaneMarshalInput, LaneMarshalOutput];
  'trainee/step': [ToolStepInput, ToolStepOutput];
  'rogue-twin/step': [ToolStepInput, ToolStepOutput];
  registrar: [RegistrarInput, RegistrarOutput];
  auditor: [AuditorInput, AuditorOutput];
  'catalog-builder': [CatalogBuilderInput, CatalogBuilderOutput];
}

/** How the orchestrator reaches the agents: over HTTP in the browser, by direct call in scripts and tests. */
export interface AgentApi {
  start(input: StartInput, signal?: AbortSignal): Promise<{ ok: true; output: StartOutput } | { ok: false; error: ApiError }>;
  call<R extends AgentRoute>(route: R, request: AgentRequest<RouteIO[R][0]>, signal?: AbortSignal): Promise<AgentResponse<RouteIO[R][1]>>;
}
