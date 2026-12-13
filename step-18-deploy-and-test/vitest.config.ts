import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    config: true,
    remoteBindings: false,
    miniflare: {
      hyperdrives: {
        HYPERDRIVE: "postgresql://stockroom:placeholder@127.0.0.1:5432/test",
        HYPERDRIVE_DEDICATED_1: "postgresql://stockroom:placeholder@127.0.0.1:5432/dedicated",
      },
      bindings: {
        RESOURCE_SUFFIX: "production",
        BETTER_AUTH_URL: "https://learn-mcp-step-18.test-account.workers.dev",
        EMBEDDER: "test",
        BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
        CONFIRMATION_SECRET: randomBytes(32).toString("base64"),
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
      },
    },
  }))],
  test: { maxWorkers: 2, exclude: ["**/node_modules/**", "widgets/**", "test/postgres/**", "test/tenancy/**/*.pg.test.ts"], setupFiles: ["./test/apply-migrations.ts"], testTimeout: 20_000, hookTimeout: 25_000 },
});
