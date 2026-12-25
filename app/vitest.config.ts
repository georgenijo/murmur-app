import { defineConfig } from 'vitest/config';
import { availableParallelism } from 'node:os';
import { resolve } from 'path';

export default defineConfig({
  resolve: {
    alias: {
      '@': resolve(__dirname, './src'),
    },
  },
  test: {
    // Vitest defaults to one worker per core less one. Several checkouts testing at once then
    // starve each other until tests hit the 5 s timeout, and more than four workers barely
    // shortens a lone run. CI's 4-core runners keep their default of three.
    // Set VITEST_MAX_WORKERS to override.
    maxWorkers: Math.min(4, Math.max(1, availableParallelism() - 1)),
    setupFiles: ['./vitest.setup.ts'],
    projects: [
      {
        extends: true,
        test: {
          name: 'node',
          environment: 'node',
          pool: 'forks',
          include: ['src/**/*.test.ts'],
        },
      },
      {
        extends: true,
        test: {
          name: 'jsdom',
          environment: 'jsdom',
          pool: 'threads',
          include: ['src/**/*.test.tsx'],
        },
      },
    ],
  },
});
