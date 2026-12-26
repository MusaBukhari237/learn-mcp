import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-04",
    entrypoint,
    compatibilityDate: "2026-12-12",
    exports: {
      // Answers each request. A Durable Object gets 30 seconds of CPU; a free-plan Worker gets 10 ms (src/request-runner.ts).
      RequestRunner: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      NOTES: bindings.kv({ id: process.env.STOCKROOM_STEP_04_KV_ID ?? "replace-with-step-04-kv-id" }),
      AUTH_DB: bindings.d1({
        id: process.env.STOCKROOM_STEP_04_D1_ID ?? "00000000-0000-4000-8000-000000000004",
        name: "learn-mcp-step-04-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : "https://learn-mcp-step-04." + (process.env.STOCKROOM_STEP_04_SUBDOMAIN ?? "replace-with-workers-subdomain") + ".workers.dev"),
    },
  },
}));
