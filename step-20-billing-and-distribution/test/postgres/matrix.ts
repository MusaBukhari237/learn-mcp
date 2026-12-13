import type { PGlite } from "@electric-sql/pglite";
import { connectorRole } from "../../scripts/migration-runner";
import { inTenant, type Sql } from "../../src/db";
import { createOrder, formChoices, listOrders, salesSummary, UnavailableOrderReference } from "../../src/order-data";
import { deterministicVector } from "../../src/embedder";
import { answerQuestion, compareDesigns, questions } from "../../src/sales";
import { findProducts, searchPolicy } from "../../src/search";

// The data matrix (book lesson 19.12): act as one company against every table
// and every route and report anything of another company's that shows up.

export const businessTables = ["customers", "categories", "products", "orders", "order_items", "company_settings", "company_playbooks", "policy_documents", "policy_passages", "imports", "import_rows", "reports", "report_totals", "event_outbox", "audit_log", "billing_sessions", "billing_plans", "billing_events", "staging.flat_sales"];

// One valid-looking row per table for a given company, to try a cross-company write.
// $1 company, $2 customer, $3 category, $4 product, $5 order, $6 policy document. Literal values, because
// a SELECT from the other company would find nothing under row-level security and test nothing.
const sampleRows: Record<string, string> = {
  billing_sessions: "INSERT INTO billing_sessions (org_id, session_id, plan) VALUES ($1, 'cs_test_probe', 'team')",
  billing_plans: "INSERT INTO billing_plans VALUES ($1, 'team', 123, 'cs_test_probe', false)",
  billing_events: "INSERT INTO billing_events VALUES ($1, 'evt_probe', 123)",
  customers: "INSERT INTO customers VALUES ($1, 'probe', 'Probe', 'probe@example.com', 'Nowhere')",
  categories: "INSERT INTO categories VALUES ($1, 'probe', 'Probe')",
  products: "INSERT INTO products VALUES ($1, 'probe', $3, 'Probe', 1)",
  orders: "INSERT INTO orders VALUES ($1, 'probe', $2, date '2026-01-01')",
  order_items: "INSERT INTO order_items VALUES ($1, $5, 99, $4, 1, 1)",
  company_settings: "INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'probe')",
  company_playbooks: "INSERT INTO company_playbooks (org_id, updated_by) VALUES ($1, 'probe')",
  policy_documents: "INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'probe', 'Probe', 'probe')",
  policy_passages: "INSERT INTO policy_passages (org_id, document_id, line, content, embedding) VALUES ($1, $6, 99, 'probe', array_fill(0::real, ARRAY[1024])::vector)",
  imports: "INSERT INTO imports (org_id, import_id, user_id, request_id, csv_hash, total_rows) VALUES ($1, gen_random_uuid(), 'probe', gen_random_uuid(), 'probe', 1)",
  import_rows: "INSERT INTO import_rows (org_id, import_id, row_no, fields) VALUES ($1, gen_random_uuid(), 1, '[\"probe\"]')",
  reports: "INSERT INTO reports (org_id, run_id, user_id, request_id, period_start, period_end) VALUES ($1, gen_random_uuid(), 'probe', gen_random_uuid(), '2026-01-01', '2026-12-31')",
  report_totals: "INSERT INTO report_totals (org_id, run_id, dimension, group_key, amount) VALUES ($1, gen_random_uuid(), 'month', '2026-01', 1)",
  event_outbox: "INSERT INTO event_outbox (org_id, event_id, name, data, user_id, request_id, dedupe_key) VALUES ($1, gen_random_uuid(), 'order.created', '{}', 'probe', gen_random_uuid(), 'probe')",
  audit_log: "INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'probe', gen_random_uuid(), 'probe', 'ok', 1)",
  "staging.flat_sales": "INSERT INTO staging.flat_sales VALUES ($1, 'probe', 1, date '2026-01-01', $2, 'Probe', 'p@example.com', 'Nowhere', 'x', 'x', 'x', '1', '1')",
};

// The statement binds only as many values as it names; PGlite rejects extra ones.
function parameterCount(statement: string) {
  return Math.max(...[...statement.matchAll(/\$(\d)/g)].map((hit) => Number(hit[1])));
}

async function fixtures(db: PGlite, org: string) {
  const one = async (sql: string) => (await db.query<{ v: string }>(sql, [org])).rows[0]?.v ?? "absent";
  return [org,
    await one("SELECT customer_id AS v FROM customers WHERE org_id = $1 LIMIT 1"),
    await one("SELECT category_id AS v FROM categories WHERE org_id = $1 LIMIT 1"),
    await one("SELECT product_id AS v FROM products WHERE org_id = $1 LIMIT 1"),
    await one("SELECT order_id AS v FROM orders WHERE org_id = $1 LIMIT 1"),
    await one("SELECT document_id AS v FROM policy_documents WHERE org_id = $1 LIMIT 1"),
  ];
}

class Done<T> extends Error {
  constructor(readonly value: T) { super("rollback"); }
}

type SetTenant = (sql: Sql, orgId: string) => Promise<unknown>;

/** Run fn as the connector role for one company (or none), then roll everything back. */
export async function probe<T>(
  db: PGlite, orgId: string | null, fn: (sql: Sql, orgId: string) => Promise<T>, setTenant: SetTenant = inTenantOnly,
) {
  try {
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${connectorRole}`);
      if (orgId) await setTenant(tx, orgId);
      let outcome: { value: T } | { error: unknown };
      try { outcome = { value: await fn(tx, orgId ?? "") }; } catch (error) { outcome = { error }; }
      throw new Done(outcome);
    });
  } catch (error) {
    if (error instanceof Done) return error.value as { value: T } | { error: unknown };
    throw error;
  }
  throw new Error("unreachable");
}

const inTenantOnly: SetTenant = (sql, orgId) => sql.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

/** Every text value that belongs to a company, so a result can be searched for foreign values. */
export async function valuesOf(db: PGlite, orgId: string) {
  const { rows } = await db.query<{ v: string }>(`
    SELECT order_id AS v FROM orders WHERE org_id = $1 UNION SELECT customer_id FROM customers WHERE org_id = $1
    UNION SELECT name FROM customers WHERE org_id = $1 UNION SELECT email FROM customers WHERE org_id = $1
    UNION SELECT city FROM customers WHERE org_id = $1 UNION SELECT product_id FROM products WHERE org_id = $1
    UNION SELECT name FROM products WHERE org_id = $1 UNION SELECT category_id FROM categories WHERE org_id = $1
    UNION SELECT title FROM policy_documents WHERE org_id = $1 UNION SELECT content FROM policy_passages WHERE org_id = $1
    UNION SELECT t ->> 'term' FROM company_playbooks, jsonb_array_elements(product_terms) t WHERE org_id = $1
    UNION SELECT s #>> '{}' FROM company_playbooks, jsonb_array_elements(sign_off_steps) s WHERE org_id = $1
  `, [orgId]);
  return new Set(rows.map(({ v }) => v));
}

async function foreignValues(db: PGlite, actor: string, victim: string) {
  const own = await valuesOf(db, actor);
  return [...await valuesOf(db, victim)].filter((value) => !own.has(value));
}

export interface Route { name: string; run(sql: Sql, orgId: string): Promise<unknown> }

/** Every read route a tool uses. createOrder is probed separately because it writes. */
export const readRoutes: Route[] = [
  { name: "list_orders", run: (sql, org) => listOrders(sql, org, { limit: 30 }) },
  ...(["month", "customer", "product"] as const).map((by) => ({
    name: `get_sales_summary(${by})`, run: (sql: Sql, org: string) => salesSummary(sql, org, { by }),
  })),
  ...questions.map((question) => ({
    name: `answer_business_question(${question})`, run: (sql: Sql, org: string) => answerQuestion(sql, org, { question }),
  })),
  { name: "open_order_form", run: formChoices },
  { name: "compare_designs", run: compareDesigns },
  // A threshold of -1 returns the nearest passages whatever they score, so a leak cannot hide behind a threshold.
  { name: "search_sales_policy", run: (sql, org) => searchPolicy(sql, org, deterministicVector("discount returns payment customer cold"), -1, 20) },
  { name: "find_products", run: (sql, org) => findProducts(sql, org, "cooler tape", deterministicVector("carrier tape cold"), -1, 20) },
];

export async function routeLeaks(db: PGlite, actor: string, victim: string, routes: Route[], runAs: "connector" | "superuser") {
  const foreign = await foreignValues(db, actor, victim);
  const leaks: string[] = [];
  for (const route of routes) {
    const result = runAs === "connector"
      ? await probe(db, actor, route.run)
      : { value: await route.run(db, actor) };
    const text = JSON.stringify("error" in result ? {} : result.value);
    const hit = foreign.find((value) => text.includes(value));
    if (hit) leaks.push(`${route.name} for ${actor} returned ${victim}'s value ${hit}`);
  }
  return leaks;
}

/** Table-level checks as the connector: reads, writes and the no-tenant case. */
export async function tableLeaks(db: PGlite, actor: string, victim: string, tables = businessTables) {
  const leaks: string[] = [];
  const victimFixtures = await fixtures(db, victim);
  for (const table of tables) {
    const read = await probe(db, actor, async (sql) =>
      (await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE org_id = $1`, [victim])).rows[0].n);
    if ("value" in read && read.value > 0) leaks.push(`${actor} read ${read.value} ${table} rows of ${victim}`);

    for (const statement of [`UPDATE ${table} SET org_id = org_id WHERE org_id = $1`, `DELETE FROM ${table} WHERE org_id = $1`]) {
      const write = await probe(db, actor, async (sql) => (await sql.query(`${statement} RETURNING 1`, [victim])).rows.length);
      if ("value" in write && write.value > 0) leaks.push(`${actor} changed ${table} rows of ${victim} with ${statement.split(" ")[0]}`);
    }

    const insert = await probe(db, actor, (sql) => sql.query(sampleRows[table], victimFixtures.slice(0, parameterCount(sampleRows[table]))));
    if ("value" in insert && (insert.value as { affectedRows?: number }).affectedRows) {
      leaks.push(`${actor} inserted a ${table} row for ${victim}`);
    }
  }
  return leaks;
}

/** A pooled connection that served a company must not show its rows to a request with no company. */
export async function noTenantLeaks(db: PGlite, orgIds: string[], setTenant: SetTenant = inTenantOnly, tables = businessTables) {
  const leaks: string[] = [];
  for (const org of orgIds) {
    // A committed warm-up request, the way a pooled connection is reused.
    await db.transaction(async (tx) => {
      await tx.exec(`SET LOCAL ROLE ${connectorRole}`);
      await setTenant(tx, org);
      await tx.query("SELECT count(*) FROM orders");
    });
    for (const table of tables) {
      const seen = await probe(db, null, async (sql) => (await sql.query(`SELECT org_id FROM ${table}`)).rows.length);
      if ("value" in seen && seen.value > 0) leaks.push(`a request with no company read ${seen.value} ${table} rows after ${org}`);
    }
  }
  return leaks;
}

export async function orderWriteLeaks(db: PGlite, actor: string, victim: string, victimCustomer: string, victimProduct: string) {
  const attempt = await probe(db, actor, (sql, org) => createOrder(sql, org, {
    customerId: victimCustomer, orderedOn: "2026-12-30", items: [{ productId: victimProduct, quantity: 1 }],
  }, { orgId: org, userId: "probe-user", requestId: crypto.randomUUID() }));
  return "error" in attempt && attempt.error instanceof UnavailableOrderReference
    ? [] : [`${actor} created an order from ${victim}'s customer and product`];
}

export async function runDataMatrix(db: PGlite, orgIds: string[], setTenant: SetTenant = inTenantOnly) {
  const leaks: string[] = [];
  for (const actor of orgIds) {
    for (const victim of orgIds.filter((org) => org !== actor)) {
      leaks.push(...await tableLeaks(db, actor, victim));
      leaks.push(...await routeLeaks(db, actor, victim, readRoutes, "connector"));
    }
  }
  leaks.push(...await noTenantLeaks(db, orgIds, setTenant));
  return leaks;
}

/** The query check: run every route with row-level security out of the picture (the owner is a superuser). */
export async function runQueryCheck(db: PGlite, orgIds: string[], routes = readRoutes) {
  const leaks: string[] = [];
  for (const actor of orgIds) {
    for (const victim of orgIds.filter((org) => org !== actor)) leaks.push(...await routeLeaks(db, actor, victim, routes, "superuser"));
  }
  return leaks;
}
