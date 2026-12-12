import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-04",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      NOTES: bindings.kv({ id: "replace-with-step-04-kv-id" }),
      AUTH_DB: bindings.d1({
        id: "00000000-0000-4000-8000-000000000004",
        name: "learn-mcp-step-04-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : "https://learn-mcp-step-04.replace-with-workers-subdomain.workers.dev"),
    },
  },
}));
