import type { z } from "zod";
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

export async function createOrder(sql: Sql, orgId: string, input: z.infer<typeof createOrderInput>) {
  const orderId = crypto.randomUUID();
  const header = await sql.query<{ order_id: string }>(`
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on)
    SELECT c.org_id, $2, c.customer_id, $4::date FROM customers c
    WHERE c.org_id = $1 AND c.customer_id = $3 RETURNING order_id
  `, [orgId, orderId, input.customerId, input.orderedOn]);
  if (header.rows.length !== 1) throw new UnavailableOrderReference();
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
  return { orderId, lines: lines.rows.length, totalCents: totalCents.toString() };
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
