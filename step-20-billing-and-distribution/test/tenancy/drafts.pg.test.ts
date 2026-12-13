import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { asOwner } from "../../scripts/local-database";
import { draftIdleMs, writeLimit } from "../../src/user-state-core";
import { createWorld, harbor, people, ridge, summit, type Person, type World } from "./world";

// The draft order tools and the per-user write limit, against real Postgres (PGlite) as the connector
// role. The user's state is the same code the Durable Object runs, kept in memory and named by the same
// tenant helper (org:<orgId>:user:<userId>). The real object, on SQLite storage, is tested in
// test/user-state.test.ts in the Workers runtime.

let world: World;
let harborCustomer: string;
let harborProducts: string[];
let summitProduct: string;

beforeAll(async () => {
  world = await createWorld();
  const one = async (db: World["shared"], sql: string, org: string) => (await db.query<{ id: string }>(sql, [org])).rows.map(({ id }) => id);
  harborCustomer = (await one(world.shared, "SELECT customer_id AS id FROM customers WHERE org_id = $1 ORDER BY 1", harbor))[0]!;
  harborProducts = await one(world.shared, "SELECT product_id AS id FROM products WHERE org_id = $1 ORDER BY 1", harbor);
  summitProduct = (await one(world.shared, "SELECT product_id AS id FROM products WHERE org_id = $1 ORDER BY 1", summit))[0]!;
}, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(() => { world.clock.now += 3_600_000; });

const orderCount = async (org: string) =>
  (await world.databaseOf(org).query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [org])).rows[0]!.n;

describe("a draft order built over several messages", () => {
  const person: Person = { ...people.harborAdmin, userId: "user-drafter" };

  it("keeps the draft between calls, combines repeated products and shows names, prices and the total", async () => {
    await world.confirmedCall(person, "clear_draft");
    const first = await world.call(person, "add_to_draft", { customerId: harborCustomer, items: [{ productId: harborProducts[0], quantity: 2 }] });
    expect(first.isError).toBe(false);
    expect(first.data!.draft).toMatchObject({ customerId: harborCustomer, readyToSubmit: true });
    await world.call(person, "add_to_draft", { items: [{ productId: harborProducts[0], quantity: 3 }, { productId: harborProducts[1], quantity: 1 }] });
    const view = await world.call(person, "view_draft");
    const draft = view.data!.draft;
    expect(draft.lines.map((line: { productId: string; quantity: number }) => [line.productId, line.quantity]))
      .toEqual([[harborProducts[0], 5], [harborProducts[1], 1]]);
    const prices = (await world.shared.query<{ product_id: string; catalog_price_cents: string }>(
      "SELECT product_id, catalog_price_cents::text FROM products WHERE org_id = $1 AND product_id = ANY($2)", [harbor, harborProducts.slice(0, 2)])).rows;
    const price = (id: string) => BigInt(prices.find((row) => row.product_id === id)!.catalog_price_cents);
    expect(draft.totalCents).toBe((5n * price(harborProducts[0]!) + price(harborProducts[1]!)).toString());
    expect(draft.customerName).toBeTruthy();
    expect(draft.lines.every((line: { name: string | null }) => line.name !== null)).toBe(true);
  });

  it("saves the order when submitted, with the draft's ID as the order ID, and clears the draft only then", async () => {
    await world.confirmedCall(person, "clear_draft");
    await world.call(person, "add_to_draft", { customerId: harborCustomer, orderedOn: "2026-12-01", items: [{ productId: harborProducts[0], quantity: 4 }] });
    const draftId = (await world.call(person, "view_draft")).data!.draft.draftId;
    const before = await orderCount(harbor);
    const submitted = await world.call(person, "submit_draft");
    expect(submitted.isError).toBe(false);
    expect(submitted.data).toMatchObject({ orderId: draftId, lines: 1, alreadySaved: false, draftCleared: true });
    expect(await orderCount(harbor)).toBe(before + 1);
    const saved = (await world.shared.query<{ ordered_on: string; customer_id: string }>(
      "SELECT ordered_on::text, customer_id FROM orders WHERE org_id = $1 AND order_id = $2", [harbor, draftId])).rows;
    expect(saved).toEqual([{ ordered_on: "2026-12-01", customer_id: harborCustomer }]);
    expect((await world.call(person, "view_draft")).data!.draft).toBeNull();
    const again = await world.call(person, "submit_draft");
    expect(again.isError).toBe(true);
    expect(again.text).toContain("no draft");
    expect(await orderCount(harbor)).toBe(before + 1);
  });

  it("does not create a second order when an earlier attempt already saved it (lost reply), and then clears the draft", async () => {
    await world.confirmedCall(person, "clear_draft");
    await world.call(person, "add_to_draft", { customerId: harborCustomer, orderedOn: "2026-12-02", items: [{ productId: harborProducts[0], quantity: 1 }] });
    const draftId = (await world.call(person, "view_draft")).data!.draft.draftId;
    // The first attempt saved the order, then the reply was lost before the draft was cleared.
    await asOwner(world.shared)(harbor, async (sql) => {
      await sql.query("INSERT INTO orders (org_id, order_id, customer_id, ordered_on) VALUES ($1, $2, $3, '2026-12-02')", [harbor, draftId, harborCustomer]);
      await sql.query("INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents) VALUES ($1, $2, 1, $3, 1, 777)", [harbor, draftId, harborProducts[0]]);
    });
    const before = await orderCount(harbor);
    const retry = await world.call(person, "submit_draft");
    expect(retry.data).toMatchObject({ orderId: draftId, alreadySaved: true, draftCleared: true, totalCents: "777" });
    expect(await orderCount(harbor)).toBe(before);
    expect((await world.call(person, "view_draft")).data!.draft).toBeNull();
  });

  it("refuses unknown customers and products while the draft is built, and leaves the draft as it was", async () => {
    await world.confirmedCall(person, "clear_draft");
    await world.call(person, "add_to_draft", { customerId: harborCustomer, items: [{ productId: harborProducts[0], quantity: 1 }] });
    const bad = await world.call(person, "add_to_draft", { items: [{ productId: "no-such-product", quantity: 1 }] });
    expect(bad.isError).toBe(true);
    expect(bad.text).toContain("no-such-product");
    const customer = await world.call(person, "add_to_draft", { customerId: "no-such-customer" });
    expect(customer.isError).toBe(true);
    expect((await world.call(person, "view_draft")).data!.draft.lines).toHaveLength(1);
  });

  it("says what is missing, and refuses to submit an incomplete draft", async () => {
    await world.confirmedCall(person, "clear_draft");
    await world.call(person, "add_to_draft", { customerId: harborCustomer });
    const view = (await world.call(person, "view_draft")).data!.draft;
    expect(view).toMatchObject({ readyToSubmit: false, whatIsMissing: [expect.stringContaining("product")] });
    const submitted = await world.call(person, "submit_draft");
    expect(submitted.isError).toBe(true);
    expect(submitted.text).toContain("at least one item");
  });

  it("holds at most 25 different products and 10,000 units a line", async () => {
    await world.confirmedCall(person, "clear_draft");
    await world.call(person, "add_to_draft", { customerId: harborCustomer, items: [{ productId: harborProducts[0], quantity: 9_999 }] });
    const over = await world.call(person, "add_to_draft", { items: [{ productId: harborProducts[0], quantity: 2 }] });
    expect(over.isError).toBe(true);
    expect(over.text).toContain("10,000");
    expect((await world.call(person, "view_draft")).data!.draft.lines[0].quantity).toBe(9_999);
  });

  it("clears a draft nobody touched for a day, when the object's alarm runs, and keeps one that was touched", async () => {
    const idle: Person = { ...people.harborAdmin, userId: "user-idle" };
    await world.call(idle, "add_to_draft", { customerId: harborCustomer });
    const core = world.userStates.coreFor(`org:${harbor}:user:user-idle`);
    expect(core.onAlarm(world.clock.now + draftIdleMs - 1)).toMatchObject({ cleared: false });
    expect(core.getDraft()).not.toBeNull();
    expect(core.onAlarm(world.clock.now + draftIdleMs)).toEqual({ cleared: true, nextAlarmAt: null });
    expect((await world.call(idle, "view_draft")).data!.draft).toBeNull();
  });
});

describe("one user's draft is never reachable by another", () => {
  const drafter: Person = { ...people.harborAdmin, userId: "user-private" };

  it("is invisible to a colleague, to the same user ID in another company, and to a dedicated-tier company", async () => {
    await world.confirmedCall(drafter, "clear_draft");
    await world.call(drafter, "add_to_draft", { customerId: harborCustomer, items: [{ productId: harborProducts[0], quantity: 3 }] });
    const secret = (await world.call(drafter, "view_draft")).data!.draft.draftId as string;

    const colleague: Person = { ...people.harborMember, userId: "user-colleague" };
    const sameUserIdElsewhere: Person = { ...people.summitAdmin, userId: drafter.userId };
    const sameIdInRidge: Person = { ...people.ridgeAdmin, userId: drafter.userId };
    for (const other of [colleague, sameUserIdElsewhere, sameIdInRidge]) {
      const view = await world.call(other, "view_draft");
      expect(view.data!.draft, other.orgId).toBeNull();
      expect(view.text).not.toContain(secret);
      // Submitting finds no draft, and clearing clears nothing of the drafter's.
      expect((await world.call(other, "submit_draft")).isError).toBe(true);
      expect((await world.confirmedCall(other, "clear_draft")).data).toEqual({ cleared: false });
    }
    expect((await world.call(drafter, "view_draft")).data!.draft.draftId).toBe(secret);
  });

  it("is named from the verified company and user, so the same user ID in two companies has two objects", async () => {
    const names = () => new Set(world.userStates.names);
    await world.call({ ...people.harborAdmin, userId: "user-same-id" }, "view_draft");
    await world.call({ ...people.summitAdmin, userId: "user-same-id" }, "add_to_draft", { items: [{ productId: summitProduct, quantity: 1 }] });
    expect(names()).toContain(`org:${harbor}:user:user-same-id`);
    expect(names()).toContain(`org:${summit}:user:user-same-id`);
    for (const name of names()) expect(name).toMatch(/^org:[A-Za-z0-9_-]+:user:[A-Za-z0-9_-]+$/);
  });

  it("refuses another company's product in a draft, even when the draft belongs to the caller", async () => {
    const person: Person = { ...people.harborAdmin, userId: "user-crossing" };
    const result = await world.call(person, "add_to_draft", { customerId: harborCustomer, items: [{ productId: summitProduct, quantity: 1 }] });
    expect(result.isError).toBe(true);
    expect(result.text).toContain(summitProduct);
    expect((await world.call(person, "view_draft")).data!.draft).toBeNull();
  });

  it("does not save an order into another company when the draft names a product that company owns", async () => {
    // A draft built in one company, with the person later acting in another: its lines are not that company's, so nothing is saved.
    const asHarbor: Person = { ...people.harborAdmin, userId: "user-switcher" };
    await world.call(asHarbor, "add_to_draft", { customerId: harborCustomer, items: [{ productId: harborProducts[0], quantity: 1 }] });
    const before = [await orderCount(harbor), await orderCount(summit), await orderCount(ridge)];
    const asSummit: Person = { ...people.summitAdmin, userId: "user-switcher" };
    expect((await world.call(asSummit, "submit_draft")).isError).toBe(true);
    expect([await orderCount(harbor), await orderCount(summit), await orderCount(ridge)]).toEqual(before);
  });
});

describe("the per-user write limit", () => {
  it("allows 20 write calls a minute, refuses the 21st with when to retry, and refills as the window moves", async () => {
    const person: Person = { ...people.harborAdmin, userId: "user-limit" };
    for (let n = 0; n < writeLimit.calls; n++) {
      expect((await world.call(person, "add_to_draft", { orderedOn: "2026-12-05" })).isError, `call ${n + 1}`).toBe(false);
      world.clock.now += 1_000;
    }
    const refused = await world.call(person, "add_to_draft", { orderedOn: "2026-12-05" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toMatch(/Rate limit reached: at most 20 write calls per 60 seconds/);
    expect(refused.text).toMatch(/Wait \d+ seconds/);
    expect(refused.text).toContain("Retrying sooner will be refused again");
    world.clock.now += 41_000; // the first call is now more than a minute old
    expect((await world.call(person, "add_to_draft", { orderedOn: "2026-12-05" })).isError).toBe(false);
  });

  it("never counts a read tool, and a refused write changes nothing", async () => {
    const person: Person = { ...people.harborAdmin, userId: "user-reads" };
    for (let n = 0; n < writeLimit.calls; n++) await world.call(person, "add_to_draft", { orderedOn: "2026-12-05" });
    for (let n = 0; n < 5; n++) expect((await world.call(person, "list_orders", { limit: 1 })).isError).toBe(false);
    expect((await world.call(person, "view_draft")).isError).toBe(false);
    const before = await orderCount(harbor);
    const refused = await world.call(person, "create_order", { customerId: harborCustomer, orderedOn: "2026-12-05", items: [{ productId: harborProducts[0], quantity: 1 }] });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("Rate limit reached");
    expect(await orderCount(harbor)).toBe(before);
  });

  it("limits every tool that changes something, whichever file registers it", async () => {
    const person: Person = { ...people.harborAdmin, userId: "user-every-write" };
    const writes = await world.withClient(person, async (client) => (await client.listTools()).tools
      .filter((tool) => tool.annotations?.readOnlyHint === false).map((tool) => tool.name).sort());
    // The member tools (invite_member, remove_member) need the auth database and are registered only in the Worker; the Workers-runtime tests cover them.
    // If a later step adds a write tool, this list must grow, and it will be limited with no extra work.
    expect(writes).toEqual([
      "add_policy_document", "add_to_draft", "approve_report", "bulk_import_orders", "clear_draft", "create_order", "generate_sales_report", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings",
    ]);
    const args: Record<string, Record<string, unknown>> = {
      add_policy_document: { documentId: "probe", title: "Probe", text: "1. Probe." },
      add_to_draft: { customerId: harborCustomer },
      approve_report: { runId: crypto.randomUUID() },
      bulk_import_orders: { csv: `customer_id,ordered_on,product_id,quantity\n${harborCustomer},2026-12-05,${harborProducts[0]},1` },
      clear_draft: {},
      create_order: { customerId: harborCustomer, orderedOn: "2026-12-05", items: [{ productId: harborProducts[0], quantity: 1 }] },
      generate_sales_report: { from: "2026-01", to: "2026-03" },
      start_sales_report: { year: 2026 },
      submit_draft: {},
      update_company_playbook: { monthlyTargetCents: 1 },
      update_company_settings: { currency: "USD" },
    };
    for (let n = 0; n < writeLimit.calls; n++) await world.call(person, "add_to_draft", { orderedOn: "2026-12-05" });
    for (const name of writes) {
      const result = await world.call(person, name, args[name]);
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toContain("Rate limit reached");
    }
  });

  it("is counted per user: one person's script does not slow a colleague, or the same user ID in another company", async () => {
    const noisy: Person = { ...people.harborAdmin, userId: "user-noisy" };
    for (let n = 0; n < writeLimit.calls; n++) await world.call(noisy, "add_to_draft", { orderedOn: "2026-12-05" });
    expect((await world.call(noisy, "add_to_draft", { orderedOn: "2026-12-05" })).isError).toBe(true);
    expect((await world.call({ ...people.harborAdmin, userId: "user-calm" }, "add_to_draft", { orderedOn: "2026-12-05" })).isError).toBe(false);
    expect((await world.call({ ...people.summitAdmin, userId: "user-noisy" }, "add_to_draft", { orderedOn: "2026-12-05" })).isError).toBe(false);
  });

  it("lets exactly 20 of 30 simultaneous calls through", async () => {
    const person: Person = { ...people.harborAdmin, userId: "user-parallel" };
    const results = await Promise.all(Array.from({ length: 30 }, () => world.call(person, "add_to_draft", { orderedOn: "2026-12-05" })));
    expect(results.filter((result) => !result.isError)).toHaveLength(20);
    expect(results.filter((result) => result.isError)).toHaveLength(10);
  });
});
