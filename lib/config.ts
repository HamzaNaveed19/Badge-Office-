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
      fallbackModels: (env.LITELLM_FALLBACK_MODELS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      reasoningEffort: text(env.LLM_REASONING_EFFORT),
      jsonMode: on(env.USE_JSON_MODE, false),
      nativeTools: on(env.USE_NATIVE_TOOLS, false),
      timeoutMs: int(env.LLM_TIMEOUT_MS, 45_000, 5_000, 120_000),
      maxParallel: int(env.MAX_PARALLEL_LLM_CALLS, 3, 1, 3),
    },
    supabase: { url: text(env.SUPABASE_URL)?.replace(/\/+$/, ''), publishableKey: text(env.SUPABASE_PUBLISHABLE_KEY) },
    appUrl: (text(env.APP_URL) ?? 'http://localhost:3000').replace(/\/+$/, ''),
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

export function liveEnabled(config: AppConfig): boolean {
  return config.liveMode && hasModelAccess(config);
}
