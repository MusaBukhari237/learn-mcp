import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-08",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      // Replace the placeholder ID with the one printed by "cf hyperdrive create" (see NOTES.md, Deploy).
      // Locally the binding points at the dev Neon branch; the password stays in the environment, never here.
      HYPERDRIVE: bindings.hyperdrive({
        id: "00000000000000000000000000000008",
        dev: { connectionString: process.env.STOCKROOM_DEV_DATABASE_URL },
      }),
      // The enterprise company's own database, through its own Hyperdrive config. The tenants table
      // in the auth database names this binding. One binding per dedicated company.
      HYPERDRIVE_DEDICATED_1: bindings.hyperdrive({
        id: "00000000000000000000000000000118",
        dev: { connectionString: process.env.STOCKROOM_DEV_DEDICATED_1_DATABASE_URL },
      }),
      // Workers AI, for @cf/baai/bge-m3 embeddings (1,024 numbers). Remote only: tests use EMBEDDER=test instead.
      AI: bindings.ai(),
      // Local development only, and only when asked: use the deterministic embedder instead of calling Workers AI.
      ...(mode === "development" && process.env.STOCKROOM_DEV_EMBEDDER === "test" ? { EMBEDDER: bindings.text("test") } : {}),
      // Per-company settings are cached here under org:<orgId>:settings.
      SETTINGS_KV: bindings.kv({ id: "replace-with-step-08-kv-id" }),
      AUTH_DB: bindings.d1({
        id: "00000000-0000-4000-8000-000000000008",
        name: "learn-mcp-step-08-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : "https://learn-mcp-step-08.replace-with-workers-subdomain.workers.dev"),
    },
  },
}));
