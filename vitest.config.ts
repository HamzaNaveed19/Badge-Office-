import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('.', import.meta.url)).replace(/[\\/]$/, '') },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts', 'tests/**/*.test.tsx', 'packages/**/*.test.ts'],
    testTimeout: 20000,
    coverage: {
      provider: 'v8',
      include: ['lib/gateway/**', 'lib/sandbox/**', 'lib/risk/**', 'lib/badge/**', 'lib/ledger/**', 'lib/workspace/**'],
      // json-summary writes coverage/coverage-summary.json, which scripts/test-summary.ts reads.
      reporter: ['text-summary', 'text', 'json-summary'],
    },
  },
});
