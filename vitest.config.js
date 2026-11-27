import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    testTimeout: 20000,
    // Integration tests share one local PostgreSQL database and reset shared
    // fixture rows. Run test files serially to avoid cross-file interference.
    fileParallelism: false,
    include: ['tests/unit/**/*.test.js', 'tests/integration/**/*.test.js'],
  },
});
