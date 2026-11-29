/**
 * The only place that reads the environment (SRS section 20). Server only:
 * nothing here is ever sent to a browser, and no variable uses the
 * NEXT_PUBLIC_ prefix.
 */

export interface AppConfig {
  llm: {
    baseUrl?: string;
    apiKey?: string;
    model?: string;
    /**
     * A smaller, cheaper model on the same key for the short steps (lanes, owners, test cases).
     * Unset: every step uses `model`.
     */
    fastModel?: string;
    /** Other models on the same key, tried when the main one is rate-limited. */
    fallbackModels: string[];
    reasoningEffort?: string;
    jsonMode: boolean;
    nativeTools: boolean;
    timeoutMs: number;
    maxParallel: number;
  };
  /**
   * The database and sign-in service (Supabase). Server only: the browser never talks to it,
   * every read and write goes through this app's own routes with the signed-in user's session.
   */
  supabase: { url?: string; publishableKey?: string };
  /** Public address of this app, used in links inside sign-up and password-reset emails. */
  appUrl: string;
  /** Public address of the source code, shown as a link when set. */
  repoUrl?: string;
  /** Runs one signed-in user may start in 24 hours. */
  runsPerUserPerDay: number;
  /**
   * Visitors with no account. They may run the built-in demo company and nothing else:
   * nothing of theirs is stored on the server.
   */
  guest: {
    enabled: boolean;
    /** Live runs one browser may start in a day. */
    runsPerBrowserPerDay: number;
    /** Live runs all guests together may start in a day. */
    runsPerDay: number;
  };
  provider: 'litellm' | 'mock';
  /** With the mock provider: the job whose recorded model replies to play, e.g. refund-agent for fixtures/llm/refund-agent.json. */
  mockFixture?: string;
  liveMode: boolean;
  maxCallsPerRun: number;
  runsPerIpPerHour: number;
  ticketSecret: string;
  /** False when RUN_TICKET_SECRET is not set and the secret was made up for this process. */
  ticketSecretSet: boolean;
  /**
   * True on a host that runs the app as several short-lived instances. There a
   * made-up secret differs from instance to instance, so a run's tickets would
   * stop verifying part way through.
   */
  serverless: boolean;
  economy: boolean;
  version: string;
}

const on = (value: string | undefined, fallback: boolean) => (value === undefined || value === '' ? fallback : /^(on|true|1|yes)$/i.test(value.trim()));
const int = (value: string | undefined, fallback: number, min: number, max: number) => {
  const n = Number(value);
  return Number.isFinite(n) && value !== undefined && value !== '' ? Math.min(max, Math.max(min, Math.floor(n))) : fallback;
};
const text = (value: string | undefined) => (value && value.trim() ? value.trim() : undefined);

let devSecret: string | undefined;

export function getConfig(env: Record<string, string | undefined> = process.env): AppConfig {
  const secret = text(env.RUN_TICKET_SECRET);
  if (!secret && !devSecret) devSecret = `dev-${Math.random().toString(36).slice(2)}-${Date.now()}`;
  return {
    llm: {
      baseUrl: text(env.LITELLM_BASE_URL),
      apiKey: text(env.LITELLM_API_KEY),
      model: text(env.LITELLM_MODEL),
      fastModel: text(env.LITELLM_MODEL_FAST),
      fallbackModels: (env.LITELLM_FALLBACK_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      reasoningEffort: text(env.LLM_REASONING_EFFORT),
      jsonMode: on(env.USE_JSON_MODE, false),
      nativeTools: on(env.USE_NATIVE_TOOLS, false),
      timeoutMs: int(env.LLM_TIMEOUT_MS, 45_000, 5_000, 120_000),
      maxParallel: int(env.MAX_PARALLEL_LLM_CALLS, 3, 1, 3),
    },
    supabase: { url: text(env.SUPABASE_URL)?.replace(/\/+$/, ''), publishableKey: text(env.SUPABASE_PUBLISHABLE_KEY) },
    appUrl: (text(env.APP_URL) ?? 'http://localhost:3000').replace(/\/+$/, ''),
    // Only an https address is ever shown as a link.
    repoUrl: /^https:\/\/[^\s"'<>]+$/.test(text(env.REPO_URL) ?? '') ? text(env.REPO_URL) : undefined,
    runsPerUserPerDay: int(env.MAX_RUNS_PER_USER_PER_DAY, 5, 1, 1000),
    guest: {
      enabled: on(env.GUEST_MODE, true),
      runsPerBrowserPerDay: int(env.GUEST_RUNS_PER_BROWSER_PER_DAY, 3, 1, 1000),
      runsPerDay: int(env.GUEST_RUNS_PER_DAY, 25, 1, 100_000),
    },
    provider: env.LLM_PROVIDER === 'mock' ? 'mock' : 'litellm',
    mockFixture: text(env.MOCK_LLM_FIXTURE),
    liveMode: on(env.LIVE_MODE, true),
    maxCallsPerRun: int(env.MAX_LLM_CALLS_PER_RUN, 30, 5, 60),
    // Judges may share one office address, so this is generous; the per-browser and per-day caps do the fine work.
    runsPerIpPerHour: int(env.RATE_LIMIT_RUNS_PER_IP_PER_HOUR, 20, 1, 1000),
    ticketSecret: secret ?? devSecret!,
    ticketSecretSet: !!secret,
    serverless: !!(text(env.VERCEL) || text(env.AWS_LAMBDA_FUNCTION_NAME) || text(env.NETLIFY)),
    economy: on(env.ECONOMY_MODE, false),
    version: '0.1.0',
  };
}

/** True when the database and sign-in service are configured. */
export function hasDatabase(config: AppConfig): boolean {
  return !!(config.supabase.url && config.supabase.publishableKey);
}

/** True when the server has everything it needs to call a model. */
export function hasModelAccess(config: AppConfig): boolean {
  return config.provider === 'mock' || !!(config.llm.baseUrl && config.llm.apiKey && config.llm.model);
}

/**
 * Why this deployment cannot be trusted to finish a live run, in words, or
 * undefined when it can. A run's tickets are signed with RUN_TICKET_SECRET; on
 * a host with several instances a missing secret means each instance signs
 * with its own, and a run fails as soon as two of them have handled it.
 */
export function misconfigured(config: AppConfig): string | undefined {
  if (config.serverless && !config.ticketSecretSet) return 'This deployment is missing RUN_TICKET_SECRET, so a live run could not be trusted to finish. Set it to a long random value and redeploy.';
  return undefined;
}

export function liveEnabled(config: AppConfig): boolean {
  return config.liveMode && hasModelAccess(config) && !misconfigured(config);
}
