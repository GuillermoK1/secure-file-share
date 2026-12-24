import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // The simulator is slow to start on a busy computer.
    testTimeout: 30_000,
    hookTimeout: 30_000,
    // The browser tests are heavy, so only a few files run at once.
    maxWorkers: 3,
    // Keeps the throwaway spike out of the run.
    include: ['test/**/*.test.ts'],
  },
});
