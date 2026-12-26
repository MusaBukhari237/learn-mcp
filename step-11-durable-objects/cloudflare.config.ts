import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-11",
    entrypoint,
    compatibilityDate: "2026-12-12",
    // Durable Object classes, with SQLite-backed storage. They live in this same Worker, so the code reaches them
    // through ctx.exports (exports.UserState from "cloudflare:workers"), and this entry is what creates each namespace.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      // Answers each request. A Durable Object gets 30 seconds of CPU; a free-plan Worker gets 10 ms (src/request-runner.ts).
      RequestRunner: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      // Set the step-specific Hyperdrive ID in the deployment environment.
      // Locally the binding points at the dev Neon branch; the password stays in the environment, never here.
      HYPERDRIVE: bindings.hyperdrive({
        id: process.env.STOCKROOM_STEP_11_SHARED_ID ?? "00000000000000000000000000000011",
        dev: { connectionString: process.env.STOCKROOM_DEV_DATABASE_URL },
      }),
      // The enterprise company's own database, through its own Hyperdrive config. The tenants table
      // in the auth database names this binding. One binding per dedicated company.
      HYPERDRIVE_DEDICATED_1: bindings.hyperdrive({
        id: process.env.STOCKROOM_STEP_11_DEDICATED_ID ?? "00000000000000000000000000000121",
        dev: { connectionString: process.env.STOCKROOM_DEV_DEDICATED_1_DATABASE_URL },
      }),
      // Workers AI, for @cf/baai/bge-m3 embeddings (1,024 numbers). Remote only: tests use EMBEDDER=test instead.
      AI: bindings.ai(),
      // Local development only, and only when asked: use the deterministic embedder instead of calling Workers AI.
      ...(mode === "development" && process.env.STOCKROOM_DEV_EMBEDDER === "test" ? { EMBEDDER: bindings.text("test") } : {}),
      // Per-company settings are cached here under org:<orgId>:settings.
      SETTINGS_KV: bindings.kv({ id: process.env.STOCKROOM_STEP_11_KV_ID ?? "replace-with-step-11-kv-id" }),
      AUTH_DB: bindings.d1({
        id: process.env.STOCKROOM_STEP_11_D1_ID ?? "00000000-0000-4000-8000-000000000011",
        name: "learn-mcp-step-11-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : "https://learn-mcp-step-11." + (process.env.STOCKROOM_STEP_11_SUBDOMAIN ?? "replace-with-workers-subdomain") + ".workers.dev"),
    },
  },
}));
