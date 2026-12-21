import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    setupFiles: ['./tests/setup.ts'],
    // Several integration suites share one Mongo test instance and must not
    // mutate it concurrently.
    fileParallelism: false,
  },
});
