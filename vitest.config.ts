import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['test/**/*.test.{ts,mts,mjs}'],
    testTimeout: 30000,
  },
});
