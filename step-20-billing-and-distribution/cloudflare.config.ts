import { bindings, defineConfig, exports, triggers } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };
import { eventDlqName, eventQueueName, importDlqName, importQueueName, reportWorkflowName } from "./src/resource-names.ts";

export default defineConfig(({ mode }) => {
  const suffix = mode === "staging" ? "-staging" : mode === "production" ? "" : "-dev";
  const name = "learn-mcp-step-20" + suffix;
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
      MonthlyUsage: exports.durableObject({storage:"sqlite"}),
      UserState: exports.durableObject({ storage: "sqlite" }),
      // Answers each request. A Durable Object gets 30 seconds of CPU; a free-plan Worker gets 10 ms (src/request-runner.ts).
      RequestRunner: exports.durableObject({ storage: "sqlite" }),
      // One object for each company, named org:<orgId>: its webhook subscriptions (step 15).
      CompanyEvents: exports.durableObject({ storage: "sqlite" }),
      GenerateSalesReport: exports.workflow({ name: reportWorkflowName + suffix }),
    },
    triggers: [
      triggers.queue({ name: importQueueName + suffix, maxBatchSize: 5, maxBatchTimeout: 2, maxRetries: 4, retryDelay: 10, deadLetterQueue: importDlqName + suffix }),
      triggers.queue({ name: importDlqName + suffix, maxBatchSize: 5, maxBatchTimeout: 2, maxRetries: 20, retryDelay: 60 }),
      // One message for each (event, subscription). A slow client holds up only its own messages.
      triggers.queue({ name: eventQueueName + suffix, maxBatchSize: 10, maxBatchTimeout: 2, maxRetries: 6, retryDelay: 30, deadLetterQueue: eventDlqName + suffix }),
      triggers.queue({ name: eventDlqName + suffix, maxBatchSize: 10, maxBatchTimeout: 2, maxRetries: 3, retryDelay: 60 }),
      // Publishes any event that was saved but not sent. The outbox makes a missed send harmless; this makes it short.
      // Every six hours, not every few minutes: each run wakes Neon, and the free plan has a monthly compute allowance.
      triggers.scheduled({ schedule: "0 */6 * * *" }),
    ],
    env: {
      RESOURCE_SUFFIX: bindings.text(suffix || "production"),
      ORDER_IMPORTS: bindings.queue({ name: importQueueName + suffix }),
      EVENT_DELIVERIES: bindings.queue({ name: eventQueueName + suffix }),
      SALES_REPORT: bindings.workflow({ name: reportWorkflowName + suffix, worker: name, exportName: "GenerateSalesReport" }),
      // Replace the placeholder ID with the one printed by "cf hyperdrive create" (see NOTES.md, Deploy).
      // Locally the binding points at the dev Neon branch; the password stays in the environment, never here.
      HYPERDRIVE: bindings.hyperdrive({
        id: value("SHARED_ID") ?? "00000000000000000000000000202443",
        dev: { connectionString: process.env.STOCKROOM_DEV_DATABASE_URL },
      }),
      // The enterprise company's own database, through its own Hyperdrive config. The tenants table
      // in the auth database names this binding. One binding per dedicated company.
      HYPERDRIVE_DEDICATED_1: bindings.hyperdrive({
        id: value("DEDICATED_ID") ?? "00000000000000000000000000202814",
        dev: { connectionString: process.env.STOCKROOM_DEV_DEDICATED_1_DATABASE_URL },
      }),
      // Workers AI, for @cf/baai/bge-m3 embeddings (1,024 numbers). Remote only: tests use EMBEDDER=test instead.
      AI: bindings.ai(),
      // Local development only, and only when asked: use the deterministic embedder instead of calling Workers AI.
      ...(mode === "development" && process.env.STOCKROOM_DEV_EMBEDDER === "test" ? { EMBEDDER: bindings.text("test") } : {}),
      // Per-company settings are cached here under org:<orgId>:settings.
      SETTINGS_KV: bindings.kv({ id: value("KV_ID") ?? "replace-with-step-20-kv-id" }),
      AUTH_DB: bindings.d1({
        id: value("D1_ID") ?? "00000000-0000-4000-8000-000000000020",
        name: name + "-auth",
      }),
      STRIPE_KEY: bindings.secret(),
      STRIPE_WEBHOOK_SECRET: bindings.secret(),
      LISTED: bindings.text(value("LISTED") ?? "false"),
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
