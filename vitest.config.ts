import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Keeps the throwaway spike out of the run.
    include: ['test/**/*.test.ts'],
  },
});
