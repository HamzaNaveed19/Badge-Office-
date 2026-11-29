/**
 * Write the test figures shown on the "How it works" page from an actual run of the suite.
 *
 *   npm run test:summary
 *
 * It runs every test with coverage and rewrites lib/meta/test-summary.ts with the number of test
 * files, the number of tests, today's date and the line coverage of each folder of the core. It
 * writes nothing if any test fails, so the page can only ever show the result of a run that passed.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';

const RESULTS = 'tmp/vitest-results.json';
const COVERAGE = 'coverage/coverage-summary.json';
const TARGET = 'lib/meta/test-summary.ts';
/** The folders of the deterministic core, in the order the page lists them. */
const FOLDERS = ['gateway', 'sandbox', 'risk', 'badge', 'ledger', 'workspace'] as const;

interface VitestJson {
  numTotalTests: number;
  numFailedTests: number;
  numPendingTests?: number;
  success: boolean;
  testResults: { name: string; status: string }[];
}
interface FileCoverage {
  lines: { total: number; covered: number };
}

function main(): number {
  mkdirSync('tmp', { recursive: true });
  // One fixed command line, run through the shell so that npx is found on every platform.
  const run = spawnSync(`npx vitest run --coverage --reporter=json --outputFile=${RESULTS}`, { stdio: ['ignore', 'ignore', 'inherit'], shell: true });
  if (!existsSync(RESULTS)) {
    console.error('The test run wrote no results. Run "npm test" to see why.');
    return 1;
  }
  const results = JSON.parse(readFileSync(RESULTS, 'utf8')) as VitestJson;
  if (run.status !== 0 || !results.success || results.numFailedTests > 0) {
    console.error(`Not written: ${results.numFailedTests} of ${results.numTotalTests} tests failed. Run "npm test" to see which.`);
    return 1;
  }
  if (!existsSync(COVERAGE)) {
    console.error(`Not written: ${COVERAGE} is missing, so the coverage figures are unknown.`);
    return 1;
  }

  const coverage = JSON.parse(readFileSync(COVERAGE, 'utf8')) as Record<string, FileCoverage>;
  const totals = new Map<string, { total: number; covered: number }>();
  for (const [file, entry] of Object.entries(coverage)) {
    if (file === 'total') continue;
    const folder = /[\\/]lib[\\/]([a-z]+)[\\/]/.exec(file)?.[1];
    if (!folder) continue;
    const sum = totals.get(folder) ?? { total: 0, covered: 0 };
    sum.total += entry.lines.total;
    sum.covered += entry.lines.covered;
    totals.set(folder, sum);
  }
  // Rounded down, so the page never claims more than was measured.
  const percent = (s: { total: number; covered: number } | undefined) => (s && s.total ? Math.floor((s.covered / s.total) * 100) : 0);
  const all = [...totals.values()].reduce((a, b) => ({ total: a.total + b.total, covered: a.covered + b.covered }), { total: 0, covered: 0 });
  const missing = FOLDERS.filter((f) => !totals.has(f));
  if (missing.length) {
    console.error(`Not written: no coverage was measured for ${missing.join(', ')}.`);
    return 1;
  }

  const date = new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  const lines = [
    '/**',
    ' * Results of the last full test run, shown on the how-it-works page.',
    ' * Written by "npm run test:summary" from an actual run of the suite: do not edit by hand.',
    ' * Coverage is line coverage per folder of the deterministic core, rounded down.',
    ' */',
    'export const TEST_SUMMARY = {',
    `  date: '${date}',`,
    `  files: ${results.testResults.length},`,
    `  tests: ${results.numTotalTests},`,
    `  coverage: { ${FOLDERS.map((f) => `${f}: ${percent(totals.get(f))}`).join(', ')}, all: ${percent(all)} },`,
    '};',
    '',
  ];
  writeFileSync(TARGET, lines.join('\n'));
  console.log(`Wrote ${TARGET}: ${results.numTotalTests} tests in ${results.testResults.length} files, all passing, on ${date}.`);
  console.log(`Line coverage of the core: ${percent(all)}% (${FOLDERS.map((f) => `${f} ${percent(totals.get(f))}%`).join(', ')}).`);
  return 0;
}

process.exitCode = main();
