import { defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig({
  worker: {
    name: "learn-mcp-step-01",
    entrypoint,
    compatibilityDate: "2026-12-12",
  },
});
