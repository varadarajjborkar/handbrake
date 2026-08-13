import { defineConfig } from '@playwright/test';

/**
 * End-to-end: the real agent loop, a real Chromium, the real fixture.
 *
 * There is no database, queue or object store here on purpose. The loop is
 * written against ports, so the in-memory adapters that make `pnpm demo` run
 * with no infrastructure also make the end-to-end suite run in CI in seconds --
 * and what is under test is the agent's behaviour, not Postgres'.
 *
 * The planner and verifier are the scripted pair, so no API key and no network
 * call is involved. A test that could fail because a model was having a bad day
 * would tell nobody anything.
 */
export default defineConfig({
  testDir: './tests',
  fullyParallel: false,
  workers: 1,
  timeout: 120_000,
  expect: { timeout: 10_000 },
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: process.env.FIXTURE_URL ?? 'http://localhost:3001',
  },
  webServer: {
    command: 'pnpm --filter @handbrake/fixture start',
    url: 'http://localhost:3001/api/health',
    reuseExistingServer: !process.env.CI,
    timeout: 120_000,
    cwd: '../..',
  },
});
