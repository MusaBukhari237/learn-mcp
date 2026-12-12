import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => ({
  worker: {
    name: "learn-mcp-step-06",
    entrypoint,
    compatibilityDate: "2026-12-12",
    env: {
      // Replace the placeholder ID with the one printed by "cf hyperdrive create" (see NOTES.md, Deploy).
      // Locally the binding points at the dev Neon branch; the password stays in the environment, never here.
      HYPERDRIVE: bindings.hyperdrive({
        id: "00000000000000000000000000000006",
        dev: { connectionString: process.env.STOCKROOM_DEV_DATABASE_URL },
      }),
      AUTH_DB: bindings.d1({
        id: "00000000-0000-4000-8000-000000000006",
        name: "learn-mcp-step-06-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : "https://learn-mcp-step-06.replace-with-workers-subdomain.workers.dev"),
    },
  },
}));
