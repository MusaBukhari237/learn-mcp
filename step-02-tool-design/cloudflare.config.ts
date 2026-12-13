import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-02",
    entrypoint,
    env: {
      NOTES: bindings.kv({ id: process.env.STOCKROOM_STEP_02_KV_ID ?? "replace-with-step-02-kv-id" }),
    },
    compatibilityDate: "2026-12-12",
  },
});
