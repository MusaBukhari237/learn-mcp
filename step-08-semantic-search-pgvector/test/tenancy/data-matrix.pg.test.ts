import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { noTenantLeaks, probe, runDataMatrix, tableLeaks } from "../postgres/matrix";
import { createWorld, harbor, ridge, summit, type World } from "./world";

// The step 6 data matrix, run against each tenant database the router can reach.
let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });

it("finds no leak between the two companies that share a database", async () => {
  expect(await runDataMatrix(world.shared, [harbor, summit])).toEqual([]);
});

it("finds no leak in the dedicated database, which a shared company's ID must not read either", async () => {
  expect(await runDataMatrix(world.dedicated, [ridge])).toEqual([]);
  expect(await tableLeaks(world.dedicated, harbor, ridge)).toEqual([]);
  expect(await tableLeaks(world.dedicated, ridge, harbor)).toEqual([]);
  expect(await noTenantLeaks(world.dedicated, [ridge, harbor])).toEqual([]);
});

it("blocks a query with its WHERE clause removed, because row-level security still filters it", async () => {
  async function seen(db: PGlite, org: string) {
    const result = await probe(db, org, async (sql) => (await sql.query<{ org_id: string }>(
      "SELECT DISTINCT org_id FROM orders UNION SELECT DISTINCT org_id FROM customers UNION SELECT DISTINCT org_id FROM products")).rows);
    return "value" in result ? result.value : [];
  }
  expect(await seen(world.shared, harbor)).toEqual([{ org_id: harbor }]);
  expect(await seen(world.shared, summit)).toEqual([{ org_id: summit }]);
  expect(await seen(world.dedicated, ridge)).toEqual([{ org_id: ridge }]);
  expect(await seen(world.shared, ridge)).toEqual([]);
  expect(await seen(world.dedicated, harbor)).toEqual([]);
});

it("returns nothing for a request with no company set on either database", async () => {
  for (const db of [world.shared, world.dedicated]) {
    const result = await probe(db, null, async (sql) => (await sql.query("SELECT 1 FROM orders")).rows);
    expect(result).toEqual({ value: [] });
  }
});
