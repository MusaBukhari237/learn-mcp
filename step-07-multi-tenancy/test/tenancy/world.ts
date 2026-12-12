import { PGlite } from "@electric-sql/pglite";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { connectorRole } from "../../scripts/migration-runner";
import type { Connect, Connection } from "../../src/db";
import type { SettingsCache } from "../../src/company-settings";
import { buildServer } from "../../src/server";
import type { TenantContext } from "../../src/tenant";
import { tenantDb } from "../../src/tenant-router";
import { createDatabase, seedSettings } from "../postgres/database";

// Two real Postgres databases in WebAssembly, wired the way the Worker wires Neon:
//   shared      -> HYPERDRIVE                 -> demo-harbor and demo-summit (row-level security keeps them apart)
//   dedicated-1 -> HYPERDRIVE_DEDICATED_1     -> demo-ridge, an enterprise company with its own database
// Tools run as the connector role, exactly as in production, through the same router.

export const harbor = "demo-harbor";
export const summit = "demo-summit";
export const ridge = "demo-ridge";
export const sharedOrgs = [harbor, summit];

export interface Person { orgId: string; userId: string; role: TenantContext["role"]; tier: TenantContext["tier"]; databaseBinding: string | null }

export const people = {
  harborAdmin: { orgId: harbor, userId: "user-harbor-admin", role: "admin", tier: "shared", databaseBinding: null },
  harborMember: { orgId: harbor, userId: "user-harbor-member", role: "member", tier: "shared", databaseBinding: null },
  summitAdmin: { orgId: summit, userId: "user-summit-admin", role: "owner", tier: "shared", databaseBinding: null },
  ridgeAdmin: { orgId: ridge, userId: "user-ridge-admin", role: "admin", tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1" },
} satisfies Record<string, Person>;

export class MapCache implements SettingsCache {
  readonly entries = new Map<string, string>();
  async get(key: string) { return this.entries.get(key) ?? null; }
  async put(key: string, value: string) { this.entries.set(key, value); }
  async delete(key: string) { this.entries.delete(key); }
}

/** A second shared-tier company, with its own IDs, so a leak between the two shared companies is visible. */
async function seedSummit(db: PGlite) {
  const org = summit;
  await db.query("INSERT INTO categories VALUES ($1, 'summit-camping', 'Camping')", [org]);
  await db.query("INSERT INTO customers VALUES ($1, 'summit-customer', 'Summit Outfitters', 'summit@example.com', 'Denver')", [org]);
  await db.query("INSERT INTO products VALUES ($1, 'summit-lantern', 'summit-camping', 'Camp lantern', 1500), ($1, 'summit-stove', 'summit-camping', 'Trail stove', 4200)", [org]);
  for (let n = 1; n <= 6; n++) {
    await db.query("INSERT INTO orders VALUES ($1, $2, 'summit-customer', $3::date)", [org, `summit-order-${n}`, `2026-0${n}-10`]);
    await db.query("INSERT INTO order_items VALUES ($1, $2, 1, $3, $4, $5)",
      [org, `summit-order-${n}`, n % 2 ? "summit-lantern" : "summit-stove", n, n % 2 ? 1500 : 4200]);
  }
}

export async function createWorld() {
  const shared = await createDatabase({ demoOrgs: [harbor] });
  await seedSummit(shared);
  const dedicated = await createDatabase({ demoOrgs: [ridge] });
  await seedSettings(shared, sharedOrgs);
  await seedSettings(dedicated, [ridge]);

  const databases = new Map([["pglite://shared", shared], ["pglite://dedicated-1", dedicated]]);
  const reached: string[] = [];
  const connect: Connect = async (target) => {
    const db = databases.get(target);
    if (!db) throw new Error(`No such database: ${target}`);
    reached.push(target);
    await db.exec(`SET ROLE ${connectorRole}`);
    const connection: Connection = {
      query: (text, values) => db.query(text, values) as never,
      close: async () => { await db.exec("RESET ROLE"); },
    };
    return connection;
  };
  const env = {
    HYPERDRIVE: { connectionString: "pglite://shared" },
    HYPERDRIVE_DEDICATED_1: { connectionString: "pglite://dedicated-1" },
  };
  const cache = new MapCache();

  async function call(person: Person, name: string, args: Record<string, unknown> = {}) {
    const ctx: TenantContext = { ...person, requestId: crypto.randomUUID() };
    const server = buildServer({ ctx, withCompany: tenantDb(env, ctx, connect), cache });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "tenancy-tests", version: "1.0.0" });
    await client.connect(clientSide);
    try {
      const result = await client.callTool({ name, arguments: args });
      return {
        isError: result.isError === true,
        data: result.structuredContent as Record<string, any> | undefined, // eslint-disable-line -- test helper reads many shapes
        text: JSON.stringify(result),
      };
    } finally {
      await client.close();
      await server.close();
    }
  }

  return {
    shared, dedicated, env, cache, reached, connect, call,
    databaseOf: (org: string) => (org === ridge ? dedicated : shared),
    close: async () => { await shared.close(); await dedicated.close(); },
  };
}

export type World = Awaited<ReturnType<typeof createWorld>>;
