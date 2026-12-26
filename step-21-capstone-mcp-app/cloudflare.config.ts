import { bindings, defineConfig, exports } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

export default defineConfig(({ mode }) => {
  const suffix = mode === "staging" ? "-staging" : mode === "production" ? "" : "-dev";
  const name = "learn-mcp-step-21" + suffix;
  const value = (key: string) => process.env["STOCKROOM_" + (mode ?? "development").toUpperCase() + "_" + key];
  const domain = value("DOMAIN");
  const origin = domain ? "https://" + domain : "https://" + name + "." + (value("SUBDOMAIN") || "replace-with-workers-subdomain") + ".workers.dev";
  return {
  worker: {
    name,
    ...(domain ? { domains: [domain] } : {}),
    entrypoint,
    observability: { enabled: true, logs: { enabled: true }, traces: { enabled: true, headSamplingRate: 0.1 } },
    compatibilityDate: "2026-12-13",
    // Durable Object classes, with SQLite-backed storage. They live in this same Worker, so the code reaches them
    // through ctx.exports (exports.UserState from "cloudflare:workers"), and this entry is what creates each namespace.
    exports: {
      UserState: exports.durableObject({ storage: "sqlite" }),
      // Answers each request. A Durable Object gets 30 seconds of CPU; a free-plan Worker gets 10 ms (src/request-runner.ts).
      RequestRunner: exports.durableObject({ storage: "sqlite" }),
    },
    env: {
      HYPERDRIVE: bindings.hyperdrive({
        id: value("SHARED_ID") ?? "00000000000000000000000000212443",
        dev: { connectionString: process.env.STOCKROOM_DEV_DATABASE_URL },
      }),
      SETTINGS_KV: bindings.kv({ id: value("KV_ID") ?? "replace-with-step-21-kv-id" }),
      AUTH_DB: bindings.d1({
        id: value("D1_ID") ?? "00000000-0000-4000-8000-000000000021",
        name: name + "-auth",
      }),
      BETTER_AUTH_SECRET: bindings.secret(),
      // Seals the confirmation state of destructive tools (HMAC). A different secret from the sign-in one, so rotating
      // either leaves the other alone. At least 32 bytes.
      CONFIRMATION_SECRET: bindings.secret(),
      BETTER_AUTH_URL: bindings.text(mode === "development"
        ? process.env.STOCKROOM_DEV_ORIGIN ?? "http://localhost:8787"
        : origin),
    },
  },
};
});
