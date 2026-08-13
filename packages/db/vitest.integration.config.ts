import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.integration.test.ts'],
    // Testcontainers has to pull and boot a real Postgres before the first
    // assertion. This is not a slow test suite, it is an honest one.
    testTimeout: 120_000,
    hookTimeout: 180_000,
    fileParallelism: false,
  },
});
