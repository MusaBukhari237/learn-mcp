import type { z } from "zod";
import { emitOrderEvents } from "./events-data";
import type { TenantEnvelope } from "./tenant";
import type { createOrderInput, listOrdersInput, orderRow, OrderFilters, summaryInput } from "./contracts";
import { formChoiceLimit } from "./contracts";
import type { Sql } from "./db";
import { answerQuestion } from "./sales";

// The queries behind the order tools. The schemas they use live in contracts.ts, which the
// widgets share, so what a tool takes and returns is defined once.

// One definition of which orders match the filters, used by the page and by the count, so the header
// a widget shows ("12 loaded of 37 matching") can never disagree with the rows. Each query adds the
// company condition itself, so it is visible in every query.
const narrowing = `($2::date IS NULL OR o.ordered_on >= $2) AND ($3::date IS NULL OR o.ordered_on <= $3)
  AND ($4::text IS NULL OR o.customer_id = $4)
  AND ($5::text IS NULL OR EXISTS (
    SELECT 1 FROM order_items f WHERE f.org_id = $1 AND f.order_id = o.order_id AND f.product_id = $5
  ))`;

export async function listOrders(sql: Sql, orgId: string, input: z.infer<typeof listOrdersInput>) {
  const [cursorDate = null, cursorId = null] = input.cursor?.split("~") ?? [];
  const filters = [input.from ?? null, input.through ?? null, input.customerId ?? null, input.productId ?? null];
  const { rows } = await sql.query<z.infer<typeof orderRow>>(`
    SELECT o.order_id AS "orderId", o.ordered_on::text AS "orderedOn",
      o.customer_id AS "customerId", c.name AS "customerName",
      COALESCE(SUM(i.quantity::bigint * i.unit_price_cents), 0)::text AS "totalCents"
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND ${narrowing}
      AND ($6::date IS NULL OR (o.ordered_on, o.order_id) < ($6::date, $7::text))
    GROUP BY o.org_id, o.order_id, c.name
    ORDER BY o.ordered_on DESC, o.order_id DESC LIMIT $8
  `, [orgId, ...filters, cursorDate, cursorId, input.limit + 1]);
  const counted = await sql.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM orders o WHERE o.org_id = $1 AND ${narrowing}`, [orgId, ...filters]);
  const orders = rows.slice(0, input.limit);
  const last = orders.at(-1);
  const nextCursor = rows.length > input.limit && last ? `${last.orderedOn}~${last.orderId}` : null;
  const echoed: OrderFilters = {};
  if (input.from) echoed.from = input.from;
  if (input.through) echoed.through = input.through;
  if (input.customerId) echoed.customerId = input.customerId;
  if (input.productId) echoed.productId = input.productId;
  return { orders, nextCursor, totalMatching: counted.rows[0]?.total ?? 0, filters: echoed };
}

const summaryQuestions = { month: "monthly_revenue", customer: "best_customers", product: "top_products" } as const;

export function salesSummary(sql: Sql, orgId: string, { by, from, through }: z.infer<typeof summaryInput>) {
  return answerQuestion(sql, orgId, { question: summaryQuestions[by], from, through });
}

export class UnavailableOrderReference extends Error {}

/**
 * Saves an order. The order ID is chosen by the caller when a retry must not create a second order
 * (a submitted draft uses its own draft ID); otherwise a fresh one is made.
 */
async function insertOrder(
  sql: Sql, orgId: string, input: z.infer<typeof createOrderInput>, orderId: string, envelope: TenantEnvelope,
) {
  const header = await sql.query<{ order_id: string }>(`
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on)
    SELECT c.org_id, $2, c.customer_id, $4::date FROM customers c
    WHERE c.org_id = $1 AND c.customer_id = $3
    ON CONFLICT (org_id, order_id) DO NOTHING RETURNING order_id
  `, [orgId, orderId, input.customerId, input.orderedOn]);
  if (header.rows.length === 0) return null;
  const lines = await sql.query<{ quantity: number; unit_price_cents: number }>(`
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents)
    SELECT p.org_id, $2, item.line_no, p.product_id, item.quantity, p.catalog_price_cents
    FROM jsonb_to_recordset($3::jsonb) AS item(line_no integer, product_id text, quantity integer)
    JOIN products p ON p.product_id = item.product_id
    WHERE p.org_id = $1 RETURNING quantity, unit_price_cents
  `, [orgId, orderId, JSON.stringify(input.items.map(({ productId, quantity }, index) => ({
    product_id: productId, quantity, line_no: index + 1,
  })))]);
  if (lines.rows.length !== input.items.length) throw new UnavailableOrderReference();
  const totalCents = lines.rows.reduce((sum, line) => sum + BigInt(line.quantity) * BigInt(line.unit_price_cents), 0n);
  // The announcement is written in this same transaction: if the order rolls back, so does its event.
  await emitOrderEvents(sql, orgId, envelope, { orderId, customerId: input.customerId, orderedOn: input.orderedOn, totalCents: totalCents.toString() });
  return { orderId, lines: lines.rows.length, totalCents: totalCents.toString() };
}

export async function createOrder(sql: Sql, orgId: string, input: z.infer<typeof createOrderInput>, envelope: TenantEnvelope) {
  const saved = await insertOrder(sql, orgId, input, crypto.randomUUID(), envelope);
  if (!saved) throw new UnavailableOrderReference();
  return saved;
}

/**
 * Saves the order for a draft exactly once. If an order with this ID already exists for the company
 * (the first attempt saved it, then the reply or the draft clean-up failed), it returns that order
 * and creates nothing, so a retry never makes a second one.
 */
export async function createOrderOnce(sql: Sql, orgId: string, orderId: string, input: z.infer<typeof createOrderInput>, envelope: TenantEnvelope) {
  // The unique key serializes competing inserts. This separate query sees the winner's
  // committed lines at READ COMMITTED, even when the insert had to wait for the winner.
  const inserted = await insertOrder(sql, orgId, input, orderId, envelope);
  if (inserted) return { ...inserted, alreadySaved: false };
  const existing = await sql.query<{ lines: number; totalCents: string }>(`
    SELECT count(i.line_no)::int AS lines, COALESCE(SUM(i.quantity::bigint * i.unit_price_cents), 0)::text AS "totalCents"
    FROM orders o LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1 AND o.order_id = $2 GROUP BY o.order_id HAVING count(i.line_no) > 0
  `, [orgId, orderId]);
  const saved = existing.rows[0];
  if (saved) return { orderId, lines: saved.lines, totalCents: saved.totalCents, alreadySaved: true };
  throw new UnavailableOrderReference();
}

/** Which of these IDs are not this company's: the draft tools say so while the draft is built, not at the end. */
export async function missingReferences(sql: Sql, orgId: string, customerId: string | undefined, productIds: string[]) {
  const customer = customerId === undefined ? null : await sql.query<{ id: string }>(
    "SELECT customer_id AS id FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, customerId]);
  const products = productIds.length === 0 ? { rows: [] as Array<{ id: string }> } : await sql.query<{ id: string }>(
    "SELECT product_id AS id FROM products WHERE org_id = $1 AND product_id = ANY($2::text[])", [orgId, productIds]);
  const found = new Set(products.rows.map(({ id }) => id));
  return {
    customerMissing: customer !== null && customer.rows.length === 0,
    missingProducts: [...new Set(productIds)].filter((id) => !found.has(id)),
  };
}

/** The draft's lines with this company's product names and current prices, for showing the draft. */
export async function priceDraftLines(sql: Sql, orgId: string, productIds: string[]) {
  if (productIds.length === 0) return new Map<string, { id: string; name: string; unitCents: string }>();
  const { rows } = await sql.query<{ id: string; name: string; unitCents: string }>(
    `SELECT product_id AS id, name, catalog_price_cents::text AS "unitCents"
     FROM products WHERE org_id = $1 AND product_id = ANY($2::text[])`, [orgId, productIds]);
  return new Map(rows.map((row) => [row.id, row]));
}

export async function customerName(sql: Sql, orgId: string, customerId: string) {
  const { rows } = await sql.query<{ name: string }>("SELECT name FROM customers WHERE org_id = $1 AND customer_id = $2", [orgId, customerId]);
  return rows[0]?.name ?? null;
}

/** The customers and products an order form offers: this company's, by name, one past the limit to know there are more. */
export async function formChoices(sql: Sql, orgId: string) {
  const customers = await sql.query<{ id: string; name: string }>(
    "SELECT customer_id AS id, name FROM customers WHERE org_id = $1 ORDER BY name, customer_id LIMIT $2",
    [orgId, formChoiceLimit + 1]);
  const products = await sql.query<{ id: string; name: string; unitCents: string }>(
    `SELECT product_id AS id, name, catalog_price_cents::text AS "unitCents"
     FROM products WHERE org_id = $1 ORDER BY name, product_id LIMIT $2`,
    [orgId, formChoiceLimit + 1]);
  return {
    customers: customers.rows.slice(0, formChoiceLimit),
    products: products.rows.slice(0, formChoiceLimit),
    moreCustomers: customers.rows.length > formChoiceLimit,
    moreProducts: products.rows.length > formChoiceLimit,
  };
}
