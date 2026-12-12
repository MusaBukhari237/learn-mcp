import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { questions } from "../../src/sales";
import { valuesOf } from "../postgres/matrix";
import { createWorld, harbor, people, ridge, summit, type Person, type World } from "./world";

// The cross-tenant suite. Two companies share a database (demo-harbor and demo-summit, kept apart by
// row-level security) and one enterprise company has its own (demo-ridge). Each test acts as one
// company and tries to reach another's data through the real tools, the real tenant router and a
// connector role without BYPASSRLS. Every attempt must find nothing.

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(async () => {
  world.cache.entries.clear();
  world.clock.now += 120_000; // a fresh minute, so the write limit never leaks from one test into the next
  for (const db of [world.shared, world.dedicated]) {
    await db.exec("UPDATE company_settings SET currency = 'USD', sales_threshold_cents = 100000, updated_by = 'seed'");
  }
});

const actors: Array<[string, Person]> = [
  ["a shared-tier company", people.harborAdmin],
  ["another shared-tier company", people.summitAdmin],
  ["a dedicated-tier company", people.ridgeAdmin],
];
const orgs = [harbor, summit, ridge];

async function foreign(actor: string, victim: string) {
  const own = await valuesOf(world.databaseOf(actor), actor);
  return [...await valuesOf(world.databaseOf(victim), victim)].filter((value) => !own.has(value));
}

const pairs = actors.flatMap(([label, person]) =>
  orgs.filter((org) => org !== person.orgId).map((victim) => [label, person, victim] as const));

describe.each(pairs)("%s acting against %s", (_label, person, victim) => {
  it("never sees the other company's values in any read tool", async () => {
    const secrets = await foreign(person.orgId, victim);
    expect(secrets.length).toBeGreaterThan(3);
    const results = [
      await world.call(person, "list_orders", { limit: 30 }),
      await world.call(person, "get_sales_summary", { by: "customer" }),
      await world.call(person, "get_sales_summary", { by: "product" }),
      await world.call(person, "get_sales_summary", { by: "month" }),
      await world.call(person, "compare_designs"),
      await world.call(person, "describe_schema"),
      ...await Promise.all(questions.map((question) => world.call(person, "answer_business_question", { question }))),
    ];
    for (const result of results) {
      expect(result.isError).toBe(false);
      for (const secret of secrets) expect(result.text, secret).not.toContain(secret);
    }
  });

  it("finds nothing when it guesses the other company's customer, product or order IDs", async () => {
    const [victimCustomer] = (await world.databaseOf(victim).query<{ customer_id: string }>(
      "SELECT customer_id FROM customers WHERE org_id = $1 ORDER BY 1", [victim])).rows;
    const [victimProduct] = (await world.databaseOf(victim).query<{ product_id: string }>(
      "SELECT product_id FROM products WHERE org_id = $1 ORDER BY 1", [victim])).rows;
    const byCustomer = await world.call(person, "list_orders", { customerId: victimCustomer.customer_id });
    const byProduct = await world.call(person, "list_orders", { productId: victimProduct.product_id });
    expect(byCustomer.data).toMatchObject({ orders: [], nextCursor: null, totalMatching: 0 });
    expect(byProduct.data).toMatchObject({ orders: [], nextCursor: null, totalMatching: 0 });
  });

  it("cannot create an order for the other company's customer or product, and changes nothing there", async () => {
    const db = world.databaseOf(victim);
    const before = (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [victim])).rows;
    const [victimCustomer] = (await db.query<{ customer_id: string }>("SELECT customer_id FROM customers WHERE org_id = $1", [victim])).rows;
    const [victimProduct] = (await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1", [victim])).rows;
    const own = (await world.databaseOf(person.orgId).query<{ customer_id: string; product_id: string }>(
      `SELECT (SELECT customer_id FROM customers WHERE org_id = $1 LIMIT 1) AS customer_id,
              (SELECT product_id FROM products WHERE org_id = $1 LIMIT 1) AS product_id`, [person.orgId])).rows[0];
    const attempts = [
      { customerId: victimCustomer.customer_id, orderedOn: "2026-12-30", items: [{ productId: victimProduct.product_id, quantity: 1 }] },
      { customerId: own.customer_id, orderedOn: "2026-12-30", items: [{ productId: victimProduct.product_id, quantity: 1 }] },
      { customerId: victimCustomer.customer_id, orderedOn: "2026-12-30", items: [{ productId: own.product_id, quantity: 1 }] },
    ];
    for (const attempt of attempts) {
      const result = await world.call(person, "create_order", attempt);
      expect(result.isError).toBe(true);
      expect(result.text).toContain("customer or product is unavailable");
    }
    expect((await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [victim])).rows).toEqual(before);
  });

  it("cannot change the other company's settings, and its cache entry stays its own", async () => {
    const before = (await world.databaseOf(victim).query("SELECT * FROM company_settings WHERE org_id = $1", [victim])).rows;
    await world.call(person, "update_company_settings", { currency: "EUR", salesThresholdCents: 777 });
    expect((await world.databaseOf(victim).query("SELECT * FROM company_settings WHERE org_id = $1", [victim])).rows).toEqual(before);
    const read = await world.call(person, "get_company_settings");
    expect(read.data?.settings).toMatchObject({ currency: "EUR", salesThresholdCents: 777 });
    for (const key of world.cache.entries.keys()) expect(key.startsWith("org:")).toBe(true);
    expect(world.cache.entries.has(`org:${victim}:settings`) && JSON.parse(world.cache.entries.get(`org:${victim}:settings`)!).currency === "EUR").toBe(false);
  });
});

describe("no tool accepts a company or user ID", () => {
  const tools: Array<[string, Record<string, unknown>]> = [
    ["list_orders", {}], ["get_sales_summary", { by: "month" }], ["answer_business_question", { question: "monthly_revenue" }],
    ["compare_designs", {}], ["describe_schema", {}], ["search_sales_policy", { question: "discount rules?" }], ["find_products", { question: "something cold" }],
    ["add_policy_document", { documentId: "probe", title: "Probe", text: "1. Probe." }], ["get_company_settings", {}], ["update_company_settings", { currency: "USD" }], ["get_company_playbook", {}], ["update_company_playbook", { monthlyTargetCents: 1 }],
    ["create_order", { customerId: "c", orderedOn: "2026-01-01", items: [{ productId: "p", quantity: 1 }] }],
    ["add_to_draft", { customerId: "c" }], ["view_draft", {}], ["clear_draft", {}], ["submit_draft", {}],
  ];
  it.each(tools)("%s refuses orgId, org_id, userId and tenant fields", async (name, args) => {
    for (const extra of [{ orgId: ridge }, { org_id: ridge }, { userId: "someone-else" }, { tenant: ridge }, { tier: "enterprise" }]) {
      const result = await world.call(people.harborAdmin, name, { ...args, ...extra });
      expect(result.isError, `${name} ${JSON.stringify(extra)}`).toBe(true);
      expect(result.text).toMatch(/Unrecognized key/);
    }
  });
});

describe("routing", () => {
  it("sends each company to its own database and no other", async () => {
    world.reached.length = 0;
    await world.call(people.harborAdmin, "list_orders", { limit: 1 });
    await world.call(people.summitAdmin, "list_orders", { limit: 1 });
    // A tool call may open more than one connection (the company's currency, then the page); every one must be its own database.
    expect(world.reached.length).toBeGreaterThanOrEqual(2);
    expect(new Set(world.reached)).toEqual(new Set(["pglite://shared"]));
    world.reached.length = 0;
    await world.call(people.ridgeAdmin, "list_orders", { limit: 1 });
    expect(new Set(world.reached)).toEqual(new Set(["pglite://dedicated-1"]));
  });

  it("writes an enterprise company's order into its own database only", async () => {
    const result = await world.call(people.ridgeAdmin, "create_order", {
      customerId: "ridge-customer", orderedOn: "2026-12-30", items: [{ productId: "ridge-tape", quantity: 2 }],
    });
    expect(result.isError).toBe(false);
    const id = result.data!.orderId;
    expect((await world.dedicated.query("SELECT 1 FROM orders WHERE order_id = $1", [id])).rows).toHaveLength(1);
    expect((await world.shared.query("SELECT 1 FROM orders WHERE order_id = $1", [id])).rows).toHaveLength(0);
  });

  it("shows a misrouted company nothing: a shared company sent to the dedicated database, and the reverse", async () => {
    const misrouted: Person = { ...people.harborAdmin, tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1" };
    expect((await world.call(misrouted, "list_orders")).data).toMatchObject({ orders: [], nextCursor: null, totalMatching: 0 });
    const reverse: Person = { ...people.ridgeAdmin, tier: "shared", databaseBinding: null };
    expect((await world.call(reverse, "list_orders")).data).toMatchObject({ orders: [], nextCursor: null, totalMatching: 0 });
  });

  it("returns a recoverable error, not details, when a company's database binding is missing", async () => {
    const broken: Person = { ...people.ridgeAdmin, databaseBinding: "HYPERDRIVE_DEDICATED_9" };
    const result = await world.call(broken, "list_orders");
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Could not list orders");
    expect(result.text).not.toMatch(/HYPERDRIVE|pglite/);
  });
});
