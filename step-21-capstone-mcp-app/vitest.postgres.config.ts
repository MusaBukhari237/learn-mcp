import { defineConfig } from "vitest/config";

// Real Postgres (PGlite, WebAssembly) in Node. Each file builds its own databases, which is CPU
// heavy, so a few workers at a time and generous timeouts keep slow machines green.
export default defineConfig({
  test: {
    include: ["test/postgres/**/*.test.ts", "test/tenancy/**/*.pg.test.ts"],
    maxWorkers: 2,
    hookTimeout: 90_000,
    testTimeout: 90_000,
  },
});
