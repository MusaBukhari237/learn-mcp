import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  createOrderInput, createOrderResult, formChoiceLimit, listOrdersResult, orderFormData, salesSummaryResult, widgetUris,
} from "../../src/contracts";
import { widgetHtml } from "../../src/widget-resources";
import { valuesOf } from "../postgres/matrix";
import { createWorld, harbor, people, ridge, summit, type Person, type World } from "./world";

// What the widgets add: three tools that feed a screen, a form that writes through create_order, and
// three ui:// resources. Each company must see only its own data on every one of them, and the
// screens themselves must hold no company's data at all.

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(async () => {
  world.cache.entries.clear();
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
const widgetTools = { list_orders: widgetUris.orders, get_sales_summary: widgetUris.sales, open_order_form: widgetUris.orderEntry };

async function foreign(actor: string, victim: string) {
  const own = await valuesOf(world.databaseOf(actor), actor);
  return [...await valuesOf(world.databaseOf(victim), victim)].filter((value) => !own.has(value));
}
const pairs = actors.flatMap(([label, person]) =>
  orgs.filter((org) => org !== person.orgId).map((victim) => [label, person, victim] as const));

describe("the tools that feed a screen", () => {
  it("each point at their own ui:// resource, with the legacy key for older hosts, and create_order points at none", async () => {
    const tools = await world.withClient(people.harborAdmin, async (client) => (await client.listTools()).tools);
    for (const [name, uri] of Object.entries(widgetTools)) {
      const tool = tools.find((candidate) => candidate.name === name)!;
      expect(tool._meta, name).toMatchObject({ ui: { resourceUri: uri }, "ui/resourceUri": uri });
      expect(tool.annotations?.readOnlyHint, name).toBe(true);
      expect(tool.outputSchema, name).toBeTruthy();
    }
    expect(tools.find((tool) => tool.name === "create_order")?._meta?.ui).toBeUndefined();
    expect(tools.find((tool) => tool.name === "create_order")?.annotations?.readOnlyHint).toBe(false);
  });

  it("describe their screen, so the model can choose between the table, the chart and the form", async () => {
    const tools = await world.withClient(people.harborAdmin, async (client) => (await client.listTools()).tools);
    const description = (name: string) => tools.find((tool) => tool.name === name)?.description ?? "";
    expect(description("list_orders")).toMatch(/table/i);
    expect(description("get_sales_summary")).toMatch(/chart/i);
    expect(description("open_order_form")).toMatch(/form/i);
    expect(description("open_order_form")).toMatch(/create_order/);
    // Each says when another one is the better choice.
    expect(description("list_orders")).toMatch(/get_sales_summary/);
    expect(description("get_sales_summary")).toMatch(/list_orders/);
  });

  it.each(actors)("%s gets structured results the widget's own schemas accept, and a readable text answer", async (_label, person) => {
    const orders = await world.call(person, "list_orders", { limit: 5 });
    expect(listOrdersResult.safeParse(orders.data).success).toBe(true);
    expect(orders.data!.totalMatching).toBeGreaterThanOrEqual(orders.data!.orders.length);
    expect(orders.content[1].text).toContain(`of ${orders.data!.totalMatching} matching`);
    expect(orders.content[1].text).toContain(orders.data!.orders[0].orderId);

    const month = await world.call(person, "get_sales_summary", { by: "month" });
    expect(salesSummaryResult.safeParse(month.data).success).toBe(true);
    expect(month.content[1].text).toMatch(/Revenue by month/);

    const form = await world.call(person, "open_order_form");
    expect(orderFormData.safeParse(form.data).success).toBe(true);
    expect(form.data!.today).toBe(new Date().toISOString().slice(0, 10));
    expect(form.content[1].text).toContain("create_order");
    expect(form.content[1].text).toContain(form.data!.customers[0].id);
  });

  it("says in text what a client without MCP Apps needs: the cursor for the next page", async () => {
    const page = await world.call(people.harborAdmin, "list_orders", { limit: 2 });
    expect(page.data!.nextCursor).toBeTruthy();
    expect(page.content[1].text).toContain(page.data!.nextCursor);
  });

  it("uses each company's own currency, and its minor unit, for the amounts it shows", async () => {
    await world.call(people.harborAdmin, "update_company_settings", { currency: "JPY" });
    const harborOrders = await world.call(people.harborAdmin, "list_orders", { limit: 1 });
    const summitOrders = await world.call(people.summitAdmin, "list_orders", { limit: 1 });
    expect(harborOrders.data!.currency).toBe("JPY");
    expect(harborOrders.content[1].text).toMatch(/¥/);
    expect(summitOrders.data!.currency).toBe("USD");
    expect(summitOrders.content[1].text).toMatch(/\$/);
    expect((await world.call(people.harborAdmin, "open_order_form")).data!.currency).toBe("JPY");
  });
});

describe.each(pairs)("%s acting against %s", (_label, person, victim) => {
  it("never shows the other company's customers, products or orders on a screen", async () => {
    const secrets = await foreign(person.orgId, victim);
    expect(secrets.length).toBeGreaterThan(3);
    const results = [
      await world.call(person, "list_orders", { limit: 30 }),
      await world.call(person, "get_sales_summary", { by: "month" }),
      await world.call(person, "get_sales_summary", { by: "customer" }),
      await world.call(person, "get_sales_summary", { by: "product" }),
      await world.call(person, "open_order_form"),
    ];
    for (const result of results) {
      expect(result.isError).toBe(false);
      for (const secret of secrets) expect(result.text, secret).not.toContain(secret);
    }
  });

  it("counts only its own orders, even when it filters by the other company's IDs", async () => {
    const own = await world.databaseOf(person.orgId).query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [person.orgId]);
    const all = await world.call(person, "list_orders", { limit: 1 });
    expect(all.data!.totalMatching).toBe(own.rows[0].n);
    const [victimCustomer] = (await world.databaseOf(victim).query<{ customer_id: string }>("SELECT customer_id FROM customers WHERE org_id = $1", [victim])).rows;
    const [victimProduct] = (await world.databaseOf(victim).query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1", [victim])).rows;
    for (const filter of [{ customerId: victimCustomer.customer_id }, { productId: victimProduct.product_id }]) {
      const guessed = await world.call(person, "list_orders", filter);
      expect(guessed.data).toMatchObject({ orders: [], totalMatching: 0, nextCursor: null });
    }
  });

  it("cannot have the form record an order against the other company: nothing is created or changed there", async () => {
    const db = world.databaseOf(victim);
    const before = (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [victim])).rows;
    const offered = (await world.call(person, "open_order_form")).data!;
    const [victimCustomer] = (await db.query<{ customer_id: string }>("SELECT customer_id FROM customers WHERE org_id = $1", [victim])).rows;
    const [victimProduct] = (await db.query<{ product_id: string }>("SELECT product_id FROM products WHERE org_id = $1", [victim])).rows;
    // Exactly what the form would send if someone edited the request in their browser.
    const forged = [
      { customerId: victimCustomer.customer_id, orderedOn: offered.today, items: [{ productId: offered.products[0].id, quantity: 1 }] },
      { customerId: offered.customers[0].id, orderedOn: offered.today, items: [{ productId: victimProduct.product_id, quantity: 1 }] },
    ];
    for (const request of forged) {
      expect(createOrderInput.safeParse(request).success).toBe(true);
      const result = await world.call(person, "create_order", request);
      expect(result.isError).toBe(true);
    }
    expect((await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [victim])).rows).toEqual(before);
  });
});

describe("the form's own order", () => {
  it.each(actors)("%s can place the order the form offers, and the receipt is one the form accepts", async (_label, person) => {
    const offered = (await world.call(person, "open_order_form")).data!;
    const request = {
      customerId: offered.customers[0].id, orderedOn: offered.today, items: [{ productId: offered.products[0].id, quantity: 3 }],
    };
    expect(createOrderInput.safeParse(request).success).toBe(true);
    const result = await world.call(person, "create_order", request);
    expect(result.isError).toBe(false);
    const receipt = createOrderResult.parse(result.data);
    // The total is the server's: current catalog price times the quantity, whatever the form estimated.
    expect(receipt.totalCents).toBe(String(3 * Number(offered.products[0].unitCents)));
    const stored = await world.databaseOf(person.orgId).query("SELECT org_id FROM orders WHERE order_id = $1", [receipt.orderId]);
    expect(stored.rows).toEqual([{ org_id: person.orgId }]);
  });

  it("never offers more choices than the form lists, and says when there are more", async () => {
    const result = await world.call(people.harborAdmin, "open_order_form");
    expect(result.data!.customers.length).toBeLessThanOrEqual(formChoiceLimit);
    expect(result.data!.moreCustomers).toBe(false);
  });

  it("refuses any company, user or tool-name field the form might be tricked into sending", async () => {
    for (const extra of [{ orgId: ridge }, { userId: "someone-else" }, { tool: "delete_order" }]) {
      const open = await world.call(people.harborAdmin, "open_order_form", extra);
      expect(open.isError).toBe(true);
      expect(open.text).toMatch(/Unrecognized key/);
    }
  });
});

describe("the ui:// resources", () => {
  it("are listed with the MCP Apps MIME type and a CSP that names no outside domain", async () => {
    const resources = await world.withClient(people.harborAdmin, async (client) => (await client.listResources()).resources);
    for (const uri of Object.values(widgetUris)) {
      const resource = resources.find((candidate) => candidate.uri === uri)!;
      expect(resource, uri).toBeTruthy();
      expect(resource.mimeType).toBe("text/html;profile=mcp-app");
      expect(resource._meta).toMatchObject({ ui: { csp: { connectDomains: [], resourceDomains: [] } } });
    }
  });

  it.each(actors)("serve the same page to %s as to everyone, and it is the page that was built", async (_label, person) => {
    for (const uri of Object.values(widgetUris)) {
      const read = await world.withClient(person, (client) => client.readResource({ uri }));
      expect(read.contents).toHaveLength(1);
      expect(read.contents[0]).toMatchObject({ uri, mimeType: "text/html;profile=mcp-app", text: widgetHtml[uri] });
    }
  });

  it("hold no company's data: nothing in a page is a customer, product, order or policy of any company", async () => {
    for (const org of orgs) {
      const values = [...await valuesOf(world.databaseOf(org), org)].filter((value) => value.length > 6);
      expect(values.length).toBeGreaterThan(5);
      for (const [uri, page] of Object.entries(widgetHtml)) {
        for (const value of values) expect(page, `${uri} contains ${org}'s ${value}`).not.toContain(value);
      }
    }
  });

  it("are not reachable under a made-up address", async () => {
    await expect(world.withClient(people.harborAdmin, (client) => client.readResource({ uri: "ui://stockroom/other.html" }))).rejects.toThrow();
  });
});
