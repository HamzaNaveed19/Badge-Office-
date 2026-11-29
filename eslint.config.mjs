import { defineConfig, globalIgnores } from 'eslint/config';
import nextVitals from 'eslint-config-next/core-web-vitals';
import nextTs from 'eslint-config-next/typescript';

const PURE_CORE = ['lib/catalog/**', 'lib/sandbox/**', 'lib/gateway/**', 'lib/risk/**', 'lib/ledger/**', 'lib/badge/**'];

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  globalIgnores(['.next/**', 'node_modules/**', 'coverage/**', 'tmp/**', 'next-env.d.ts']),
  {
    files: ['lib/**/*.ts'],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    // Only lib/config may read the environment (section 20).
    files: ['lib/**/*.ts', 'app/**/*.ts', 'app/**/*.tsx', 'components/**/*.tsx'],
    ignores: ['lib/config.ts'],
    rules: {
      'no-restricted-properties': ['error', { object: 'process', property: 'env', message: 'Read configuration through lib/config.' }],
    },
  },
  {
    // The deterministic core does no I/O and uses no ambient clock or randomness (FR-406).
    files: PURE_CORE,
    rules: {
      'no-restricted-globals': ['error',
        { name: 'fetch', message: 'The core makes no network calls.' },
        { name: 'XMLHttpRequest', message: 'The core makes no network calls.' },
        { name: 'process', message: 'The core reads no environment.' },
      ],
      'no-restricted-properties': ['error',
        { object: 'Date', property: 'now', message: 'Inject a clock.' },
        { object: 'Math', property: 'random', message: 'Inject a seed.' },
      ],
      'no-restricted-imports': ['error', { patterns: ['node:*', 'fs', 'path', 'crypto', '@/lib/llm/*', '@/lib/config'] }],
    },
  },
]);
