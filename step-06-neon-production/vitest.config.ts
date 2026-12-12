import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { randomBytes } from "node:crypto";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [cloudflareTest(async () => ({
    config: true,
    remoteBindings: false,
    miniflare: {
      hyperdrives: { HYPERDRIVE: "postgresql://stockroom:placeholder@127.0.0.1:5432/test" },
      bindings: {
        BETTER_AUTH_URL: "https://learn-mcp-step-06.test-account.workers.dev",
        BETTER_AUTH_SECRET: randomBytes(32).toString("base64"),
        TEST_MIGRATIONS: await readD1Migrations("./migrations"),
      },
    },
  }))],
  test: { exclude: ["**/node_modules/**", "test/postgres/**"], setupFiles: ["./test/apply-migrations.ts"], testTimeout: 20_000, hookTimeout: 25_000 },
});
