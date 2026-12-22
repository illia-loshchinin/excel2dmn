import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    coverage: {
      provider: 'v8',
      include: ['src/**/*.js'],
      reporter: ['text-summary', 'text', 'lcov'],
      reportsDirectory: 'coverage',
      // A ratchet, not a goal: set just under the measured values so a change that drops
      // coverage fails CI. Raise these when coverage rises; never lower them to make a build pass.
      // (bin/ and the CLI run as child processes in the tests, so v8 does not see cli.js.)
      thresholds: { statements: 75, branches: 67, functions: 76, lines: 78 },
    },
  },
});
