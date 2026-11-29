import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { getConfig, type AppConfig } from '../config';
import { guestMeterFor } from '../db/guest-counter';
import type { GuestMeter } from '../guard/guest-pass';
import { LiteLlmProvider } from '../llm/litellm';
import { MockProvider, type ReplyRecording } from '../llm/mock';
import type { LlmProvider } from '../llm/provider';
import { BadgeOfficeServer } from './server';

/** One server object per process. It holds the model client and the in-memory rate limiters, nothing about any run. */
const holder = globalThis as unknown as { __badgeOffice?: BadgeOfficeServer; __badgeOfficeGuests?: GuestMeter };

/**
 * The count of live runs that visitors with no account started today. Kept in
 * the database when one is configured, so every instance sees the same number,
 * and in memory otherwise (see lib/db/guest-counter).
 */
export function getGuestMeter(): GuestMeter {
  holder.__badgeOfficeGuests ??= guestMeterFor(getConfig());
  return holder.__badgeOfficeGuests;
}

/**
 * LLM_PROVIDER=mock is for development and tests only: the app then runs with no model. With
 * MOCK_LLM_FIXTURE=refund-agent it answers with the replies saved in fixtures/llm/refund-agent.json;
 * without it every agent uses its code fallback. Never set it on a production deployment.
 */
function mockProvider(config: AppConfig): LlmProvider {
  const name = config.mockFixture && /^[a-z0-9_-]+$/i.test(config.mockFixture) ? config.mockFixture : undefined;
  const file = name ? join(process.cwd(), 'fixtures', 'llm', `${name}.json`) : undefined;
  if (file && existsSync(file)) return MockProvider.replaying(JSON.parse(readFileSync(file, 'utf8')) as ReplyRecording);
  return MockProvider.silent();
}

export function getServer(): BadgeOfficeServer {
  if (!holder.__badgeOffice) {
    const config = getConfig();
    const provider = config.provider === 'mock' ? mockProvider(config) : new LiteLlmProvider(config.llm);
    // One JSON line per run start and agent step, on standard output, where the host collects logs.
    holder.__badgeOffice = new BadgeOfficeServer({ config, provider, log: (line) => console.log(JSON.stringify({ app: 'badge-office', ...line })) });
  }
  return holder.__badgeOffice;
}
