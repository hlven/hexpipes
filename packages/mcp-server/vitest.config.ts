import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/**/*.test.ts"],
    // server.test.ts and e2e-parity.test.ts spawn real Node processes.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});
