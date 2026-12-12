import { z } from "zod";
import type { Sql } from "./db";
import { answerQuestion } from "./sales";

const id = z.string().regex(/^[A-Za-z0-9_-]{1,80}$/);
const cursorSchema = z.string().max(91).refine((value) => {
  const [date, orderId, extra] = value.split("~");
  return extra === undefined && z.iso.date().safeParse(date).success && id.safeParse(orderId).success;
}, "Use the nextCursor from list_orders.");

const range = { from: z.iso.date().optional(), through: z.iso.date().optional() };
function validRange({ from, through }: { from?: string; through?: string }) {
  return !from || !through || from <= through;
}

export const listOrdersInput = z.strictObject({
  ...range,
  customerId: id.optional(),
  productId: id.optional(),
  limit: z.number().int().min(1).max(30).default(10),
  cursor: cursorSchema.optional(),
}).refine(validRange, "From must be on or before through.");

export const orderRow = z.object({
  orderId: z.string(),
  orderedOn: z.string(),
  customerId: z.string(),
  customerName: z.string(),
  totalCents: z.string(),
});

export async function listOrders(sql: Sql, orgId: string, input: z.infer<typeof listOrdersInput>) {
  const [cursorDate = null, cursorId = null] = input.cursor?.split("~") ?? [];
  const { rows } = await sql.query<z.infer<typeof orderRow>>(`
    SELECT o.order_id AS "orderId", o.ordered_on::text AS "orderedOn",
      o.customer_id AS "customerId", c.name AS "customerName",
      COALESCE(SUM(i.quantity::bigint * i.unit_price_cents), 0)::text AS "totalCents"
    FROM orders o
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    LEFT JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      AND ($2::date IS NULL OR o.ordered_on >= $2) AND ($3::date IS NULL OR o.ordered_on <= $3)
      AND ($4::text IS NULL OR o.customer_id = $4)
      AND ($5::text IS NULL OR EXISTS (
        SELECT 1 FROM order_items f WHERE f.org_id = $1 AND f.order_id = o.order_id AND f.product_id = $5
      ))
      AND ($6::date IS NULL OR (o.ordered_on, o.order_id) < ($6::date, $7::text))
    GROUP BY o.org_id, o.order_id, c.name
    ORDER BY o.ordered_on DESC, o.order_id DESC LIMIT $8
  `, [orgId, input.from ?? null, input.through ?? null, input.customerId ?? null,
    input.productId ?? null, cursorDate, cursorId, input.limit + 1]);
  const orders = rows.slice(0, input.limit);
  const last = orders.at(-1);
  const nextCursor = rows.length > input.limit && last ? `${last.orderedOn}~${last.orderId}` : null;
  return { orders, nextCursor };
}

const summaryQuestions = { month: "monthly_revenue", customer: "best_customers", product: "top_products" } as const;
export const summaryInput = z.strictObject({
  ...range, by: z.enum(["month", "customer", "product"]),
}).refine(validRange, "From must be on or before through.");

export function salesSummary(sql: Sql, orgId: string, { by, from, through }: z.infer<typeof summaryInput>) {
  return answerQuestion(sql, orgId, { question: summaryQuestions[by], from, through });
}

export const orderInput = z.strictObject({
  customerId: id,
  orderedOn: z.iso.date(),
  items: z.array(z.strictObject({ productId: id, quantity: z.number().int().min(1).max(10_000) }))
    .min(1).max(25)
    .refine((items) => new Set(items.map(({ productId }) => productId)).size === items.length, "Combine duplicate products into one line."),
});

export class UnavailableOrderReference extends Error {}

export async function createOrder(sql: Sql, orgId: string, input: z.infer<typeof orderInput>) {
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
