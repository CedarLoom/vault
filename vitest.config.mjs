import { defineConfig } from 'vitest/config';

// The tests run scripts as child processes, slower than the default timeout allows.
export default defineConfig({ test: { testTimeout: 30000 } });
