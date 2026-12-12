import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connectorRole } from "../../scripts/migration-runner";
import { createOrder, formChoices, listOrders, salesSummary, UnavailableOrderReference } from "../../src/order-data";
import { createOrderInput, formChoiceLimit, listOrdersResult, salesSummaryResult } from "../../src/contracts";
import { answerQuestion, compareDesigns } from "../../src/sales";
import { createDatabase } from "./database";
import { probe } from "./matrix";

const envelope = (orgId: string) => ({ orgId, userId: "order-test-user", requestId: crypto.randomUUID() });

let db: PGlite;
beforeAll(async () => { db = await createDatabase(); });
afterAll(async () => { await db?.close(); });

const harbor = "demo-harbor";

async function value<T>(result: Promise<{ value: T } | { error: unknown }>) {
  const outcome = await result;
  if ("error" in outcome) throw outcome.error;
  return outcome.value;
}

it("pages one company's orders with stable cursors and filters", async () => {
  await value(probe(db, harbor, async (sql, orgId) => {
    const first = await listOrders(sql, orgId, { customerId: "harbor-customer", limit: 3 });
    expect(first.orders).toHaveLength(3);
    expect(first.nextCursor).toBeTruthy();
    const next = await listOrders(sql, orgId, { customerId: "harbor-customer", limit: 3, cursor: first.nextCursor! });
    expect(next.orders).toHaveLength(3);
    expect(next.orders.some((order) => first.orders.some((prior) => prior.orderId === order.orderId))).toBe(false);
    const seen = new Set<string>();
    let cursor: string | undefined;
    do {
      const page = await listOrders(sql, orgId, { limit: 7, cursor });
      for (const { orderId } of page.orders) seen.add(orderId);
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
    expect(seen.size).toBe(24);
    const january = await listOrders(sql, orgId, { from: "2026-01-01", through: "2026-01-31", limit: 30 });
    expect(january.orders.every(({ orderedOn }) => orderedOn.startsWith("2026-01"))).toBe(true);
    expect((await listOrders(sql, orgId, { productId: "ridge-cooler", limit: 20 })).orders).toEqual([]);
    expect((await listOrders(sql, orgId, { customerId: "ridge-customer", limit: 20 })).orders).toEqual([]);
  }));
});

it("summarises revenue by month, product and customer within the context budget", async () => {
  await value(probe(db, harbor, async (sql, orgId) => {
    expect((await salesSummary(sql, orgId, { by: "customer" })).rows).toEqual([
      { label: "harbor-customer: Harbor Clinics", value: "828900" },
    ]);
    const months = await salesSummary(sql, orgId, { by: "month" });
    expect(months.rows.length).toBeLessThanOrEqual(20);
    expect(months.rows.length).toBe(12);
    expect((await answerQuestion(sql, orgId, { question: "top_products" })).rows.every(({ label }) => label.startsWith("harbor-"))).toBe(true);
    expect((await compareDesigns(sql, orgId)).conflictingCities[0].customerId).toBe("harbor-customer");
  }));
});

it("records an order and its lines in one transaction, copying today's catalog price", async () => {
  const orderedOn = "2026-12-30";
  const order = await db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${connectorRole}`);
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [harbor]);
    return createOrder(tx, harbor, { customerId: "harbor-customer", orderedOn, items: [{ productId: "harbor-tape", quantity: 3 }] }, envelope(harbor));
  });
  expect(order).toMatchObject({ lines: 1, totalCents: "825" });
  await db.query("UPDATE products SET catalog_price_cents = 999 WHERE org_id = $1 AND product_id = 'harbor-tape'", [harbor]);
  expect((await db.query("SELECT unit_price_cents FROM order_items WHERE org_id = $1 AND order_id = $2", [harbor, order.orderId])).rows)
    .toEqual([{ unit_price_cents: 275 }]);
  await db.query("UPDATE products SET catalog_price_cents = 275 WHERE org_id = $1 AND product_id = 'harbor-tape'", [harbor]);
});

it("rolls back the header and the valid lines when another line is unavailable", async () => {
  const orderedOn = "2026-11-30";
  const attempt = await probe(db, harbor, (sql, orgId) => createOrder(sql, orgId, {
    customerId: "harbor-customer", orderedOn, items: [
      { productId: "harbor-tape", quantity: 3 }, { productId: "ridge-tape", quantity: 1 },
    ],
  }, envelope(orgId)));
  expect("error" in attempt && attempt.error).toBeInstanceOf(UnavailableOrderReference);
  expect((await db.query("SELECT order_id FROM orders WHERE ordered_on = $1", [orderedOn])).rows).toEqual([]);
});

it("refuses another company's customer, and a company the token never named", async () => {
  const input = { orderedOn: "2026-11-29", items: [{ productId: "harbor-tape", quantity: 1 }] };
  const otherCustomer = await probe(db, harbor, (sql, orgId) => createOrder(sql, orgId, { ...input, customerId: "ridge-customer" }, envelope(orgId)));
  expect("error" in otherCustomer && otherCustomer.error).toBeInstanceOf(UnavailableOrderReference);
  const noCompany = await probe(db, null, (sql) => createOrder(sql, "demo-harbor", { ...input, customerId: "harbor-customer" }, envelope("demo-harbor")));
  expect("error" in noCompany).toBe(true);
});

it("counts every order that matches the filters, whatever the page holds, and echoes the filters", async () => {
  const all = Number((await db.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [harbor])).rows[0].n);
  await value(probe(db, harbor, async (sql, orgId) => {
    const firstPage = await listOrders(sql, orgId, { limit: 5 });
    expect(firstPage.orders).toHaveLength(5);
    expect(firstPage.totalMatching).toBe(all);
    expect(firstPage.filters).toEqual({});
    const january = await listOrders(sql, orgId, { from: "2026-01-01", through: "2026-01-31", limit: 1 });
    expect(january.totalMatching).toBe(2);
    expect(january.filters).toEqual({ from: "2026-01-01", through: "2026-01-31" });
    const second = await listOrders(sql, orgId, { from: "2026-01-01", through: "2026-01-31", limit: 1, cursor: january.nextCursor! });
    expect(second.totalMatching).toBe(january.totalMatching);
    expect((await listOrders(sql, orgId, { customerId: "harbor-customer", limit: 1 })).totalMatching).toBe(all);
    expect((await listOrders(sql, orgId, { customerId: "ridge-customer", limit: 1 })).totalMatching).toBe(0);
    expect((await listOrders(sql, orgId, { productId: "ridge-cooler", limit: 1 })).totalMatching).toBe(0);
  }));
});

it("returns results the widgets' own schemas accept", async () => {
  await value(probe(db, harbor, async (sql, orgId) => {
    const page = await listOrders(sql, orgId, { limit: 30 });
    expect(listOrdersResult.safeParse({ ...page, currency: "USD" }).success).toBe(true);
    const { rows } = await salesSummary(sql, orgId, { by: "month" });
    expect(salesSummaryResult.safeParse({ by: "month", currencyUnit: "cents", currency: "USD", rows, capped: false }).success).toBe(true);
  }));
});

it("offers one company's customers and products to the order form, by name, within a limit", async () => {
  const choices = await value(probe(db, harbor, (sql, orgId) => formChoices(sql, orgId)));
  expect(choices.customers).toEqual([{ id: "harbor-customer", name: "Harbor Clinics" }]);
  const stored = (await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1 ORDER BY name, product_id", [harbor])).rows;
  expect(choices.products.map((product) => product.id)).toEqual(stored.map((row) => row.product_id));
  expect(choices.products.length).toBeGreaterThan(0);
  expect(choices.products.every((product) => /^[0-9]+$/.test(product.unitCents))).toBe(true);
  expect(choices.moreCustomers).toBe(false);
  const names = choices.products.map((product) => product.name);
  expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
  // Each choice the form can send is something create_order accepts.
  const first = { customerId: choices.customers[0].id, orderedOn: "2026-12-30", items: [{ productId: choices.products[0].id, quantity: 1 }] };
  expect(createOrderInput.safeParse(first).success).toBe(true);
});

it("tells the form when a company has more customers than it lists", async () => {
  await db.query("INSERT INTO customers SELECT 'demo-harbor', 'bulk-' || n, 'Bulk ' || n, 'bulk' || n || '@example.com', 'Nowhere' FROM generate_series(1, $1::int) n", [formChoiceLimit + 5]);
  try {
    const choices = await value(probe(db, harbor, (sql, orgId) => formChoices(sql, orgId)));
    expect(choices.customers).toHaveLength(formChoiceLimit);
    expect(choices.moreCustomers).toBe(true);
  } finally {
    await db.query("DELETE FROM customers WHERE org_id = 'demo-harbor' AND customer_id LIKE 'bulk-%'");
  }
});
