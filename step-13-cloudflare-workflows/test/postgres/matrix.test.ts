import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { deterministicVector, toVector } from "../../src/embedder";
import { createDatabase, seedPolicies, seedSettings } from "./database";
import {
  orderWriteLeaks, probe, readRoutes, routeLeaks, runDataMatrix, runQueryCheck, type Route,
} from "./matrix";

const orgs = ["demo-harbor", "demo-ridge"];
let db: PGlite;
beforeAll(async () => { db = await createDatabase(); await seedSettings(db, orgs); await seedPolicies(db, ["demo-harbor", "demo-ridge"]); });
afterAll(async () => { await db?.close(); });

it("finds nothing of another company's in any table, route or write, in both directions", async () => {
  expect(await runDataMatrix(db, orgs)).toEqual([]);
  expect(await orderWriteLeaks(db, "demo-harbor", "demo-ridge", "ridge-customer", "ridge-tape")).toEqual([]);
  expect(await orderWriteLeaks(db, "demo-ridge", "demo-harbor", "harbor-customer", "harbor-tape")).toEqual([]);
});

it("passes the query check on every route with row-level security out of the picture", async () => {
  expect(await runQueryCheck(db, orgs)).toEqual([]);
});

it("sees nothing at all when a request names no company, as the connector", async () => {
  const result = await probe(db, null, async (sql) => (await sql.query("SELECT count(*)::int AS n FROM orders")).rows[0]);
  expect(result).toEqual({ value: { n: 0 } });
});

// Planted bugs: each is applied to a fresh database, and the check named for it must catch it.
it("planted bug 1: an INSERT policy with WITH CHECK (true) lets one company write another's order, and the matrix catches it", async () => {
  const bad = await createDatabase();
  await seedSettings(bad, orgs);
  await seedPolicies(bad, ["demo-harbor", "demo-ridge"]);
  try {
    await bad.exec("ALTER POLICY tenant_isolation ON orders WITH CHECK (true)");
    const leaks = await runDataMatrix(bad, orgs);
    expect(leaks).toContain("demo-harbor inserted a orders row for demo-ridge");
  } finally { await bad.close(); }
});

it("planted bug 2: a tenant set for the session instead of the transaction leaks to the next request, and the matrix catches it", async () => {
  const bad = await createDatabase();
  await seedSettings(bad, orgs);
  await seedPolicies(bad, ["demo-harbor", "demo-ridge"]);
  try {
    const sessionLevel = (sql: { query(text: string, values?: unknown[]): Promise<unknown> }, org: string) =>
      sql.query("SELECT set_config('app.tenant_id', $1, false)", [org]);
    const leaks = await runDataMatrix(bad, orgs, sessionLevel as never);
    expect(leaks.some((leak) => leak.startsWith("a request with no company read"))).toBe(true);
  } finally { await bad.close(); }
});

it("planted bug 3: a tool query with no org_id passes the matrix but fails the query check", async () => {
  const noFilter: Route = {
    name: "list_orders_without_org_id",
    run: async (sql) => (await sql.query(`
      SELECT o.order_id AS "orderId", c.name AS "customerName"
      FROM orders o JOIN customers c ON c.customer_id = o.customer_id
      ORDER BY o.order_id LIMIT 200`)).rows,
  };
  // Row-level security still hides the other company's rows, so the matrix is blind to it ...
  expect(await runDataMatrix(db, orgs)).toEqual([]);
  const withBug = [...readRoutes, noFilter];
  const connectorView = [];
  for (const [actor, victim] of [["demo-harbor", "demo-ridge"], ["demo-ridge", "demo-harbor"]]) {
    connectorView.push(...await routeLeaks(db, actor, victim, [noFilter], "connector"));
  }
  expect(connectorView).toEqual([]);
  // ... but run with row-level security out of the picture, the query check names the route.
  const leaks = await runQueryCheck(db, orgs, withBug);
  expect(leaks.length).toBeGreaterThan(0);
  expect(leaks.every((leak) => leak.startsWith("list_orders_without_org_id"))).toBe(true);
});

it("planted bug 4: a policy search with no org_id passes the matrix but fails the query check", async () => {
  const noFilter: Route = {
    name: "search_sales_policy_without_org_id",
    run: async (sql) => (await sql.query(`
      SELECT document_id AS document, line, content AS text FROM policy_passages
      ORDER BY embedding <=> $1::vector LIMIT 40`, [toVector(deterministicVector("discount returns payment customer"))])).rows,
  };
  expect(await runDataMatrix(db, orgs)).toEqual([]);
  const connectorView = [];
  for (const [actor, victim] of [["demo-harbor", "demo-ridge"], ["demo-ridge", "demo-harbor"]]) {
    connectorView.push(...await routeLeaks(db, actor, victim, [noFilter], "connector"));
  }
  expect(connectorView).toEqual([]);
  const leaks = await runQueryCheck(db, orgs, [...readRoutes, noFilter]);
  expect(leaks.length).toBeGreaterThan(0);
  expect(leaks.every((leak) => leak.startsWith("search_sales_policy_without_org_id"))).toBe(true);
});
