import { applyD1Migrations, type D1Migration } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { vi } from "vitest";

// The HTTP suite has real D1 and Durable Objects but intentionally unreachable
// Hyperdrive origins. Only the plan read is a fixture. billing.pg.test.ts runs
// both the plan query and the webhook against Postgres with the connector role.
vi.mock("../src/billing", async (load) => ({
  ...await load<typeof import("../src/billing")>(),
  planFor: async () => "free" as const,
}));

const { TEST_MIGRATIONS } = env as Env & { TEST_MIGRATIONS: D1Migration[] };
await applyD1Migrations(env.AUTH_DB, TEST_MIGRATIONS);
