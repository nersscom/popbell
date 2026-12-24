import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['tests/unit/**/*.test.ts'],
          environment: 'node',
          // Some start worker threads or read large files, which takes a busy machine a while.
          testTimeout: 20_000,
        },
      },
      {
        test: {
          name: 'e2e',
          include: ['tests/e2e/**/*.test.ts'],
          environment: 'node',
          testTimeout: 60_000,
          hookTimeout: 60_000,
          // A busy machine takes more than the usual second.
          expect: { poll: { timeout: 10_000 } },
          // Real browsers against the clock: on the small machines of GitHub a test may need another go. It is reported.
          retry: process.env.CI ? 2 : 0,
        },
      },
    ],
  },
});
