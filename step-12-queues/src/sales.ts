import { z } from "zod";
import type { Sql } from "./db";

export const questions = [
  "monthly_revenue", "top_products", "best_customers", "revenue_by_category", "revenue_by_city",
  "units_by_product", "orders_by_month", "average_order_value", "repeat_customers", "orders_by_city",
] as const;

export const questionInput = z.strictObject({
  question: z.enum(questions).describe("The predefined sales question to answer."),
  from: z.iso.date().optional().describe("Inclusive ISO date."),
  through: z.iso.date().optional().describe("Inclusive ISO date."),
}).refine(({ from, through }) => !from || !through || from <= through, "From must be on or before through.");

export type Question = z.infer<typeof questionInput>;
/** The most rows any summary returns, so an answer fits a model context. */
export const rowLimit = 20;
export const metrics = z.array(z.object({ label: z.string(), value: z.string() }));

const orderDateFilter = `o.org_id = $1 AND ($2::date IS NULL OR o.ordered_on >= $2)
  AND ($3::date IS NULL OR o.ordered_on <= $3)`;
const month = "to_char(o.ordered_on, 'YYYY-MM')";
const revenue = "sum(i.quantity::bigint * i.unit_price_cents)";
const groups = {
  monthly_revenue: [month, revenue],
  top_products: ["p.product_id || ': ' || p.name", revenue],
  best_customers: ["c.customer_id || ': ' || c.name", revenue],
  revenue_by_category: ["g.name", revenue],
  revenue_by_city: ["c.city", revenue],
  units_by_product: ["p.product_id || ': ' || p.name", "sum(i.quantity)"],
  orders_by_month: [month, "count(DISTINCT o.order_id)"],
  average_order_value: [month, `round(${revenue}::numeric / count(DISTINCT o.order_id), 2)`],
  repeat_customers: ["c.customer_id || ': ' || c.name", "count(DISTINCT o.order_id)"],
  orders_by_city: ["c.city", "count(DISTINCT o.order_id)"],
} satisfies Record<typeof questions[number], [string, string]>;

export async function answerQuestion(sql: Sql, orgId: string, input: Question) {
  const [label, metric] = groups[input.question];
  const having = input.question === "repeat_customers" ? "HAVING count(DISTINCT o.order_id) > 1" : "";
  const { rows } = await sql.query<{ label: string; value: string }>(`
    SELECT ${label} AS label, (${metric})::text AS value
    FROM orders o
    JOIN order_items i USING (org_id, order_id)
    JOIN customers c ON c.org_id = o.org_id AND c.customer_id = o.customer_id
    JOIN products p ON p.org_id = i.org_id AND p.product_id = i.product_id
    JOIN categories g ON g.org_id = p.org_id AND g.category_id = p.category_id
    WHERE ${orderDateFilter}
    GROUP BY 1 ${having}
    ORDER BY ${metric} DESC, 1 LIMIT ${rowLimit}
  `, [orgId, input.from ?? null, input.through ?? null]);
  const unit = input.question.startsWith("orders") || input.question === "repeat_customers"
    ? "orders" : input.question === "units_by_product" ? "units" : "cents";
  return { question: input.question, unit, rows };
}

export const comparisonSchema = z.object({
  flat: metrics,
  normalized: metrics,
  conflictingCities: z.array(z.object({ customerId: z.string(), cities: z.array(z.string()) })),
  bundledRows: z.number(),
});

export async function compareDesigns(sql: Sql, orgId: string) {
  const flat = await sql.query<{ label: string; value: string }>(`
    SELECT f.city AS label, sum(x.qty::bigint * x.price::bigint)::text AS value
    FROM staging.flat_sales f
    CROSS JOIN LATERAL unnest(string_to_array(f.quantities, '|'), string_to_array(f.prices_cents, '|')) x(qty, price)
    WHERE f.org_id = $1 GROUP BY f.city ORDER BY sum(x.qty::bigint * x.price::bigint) DESC, f.city LIMIT 20
  `, [orgId]);
  const conflicts = await sql.query<{ customerId: string; cities: string[] }>(`
    SELECT customer_id AS "customerId", array_agg(DISTINCT city ORDER BY city) AS cities
    FROM staging.flat_sales WHERE org_id = $1 GROUP BY customer_id
    HAVING count(DISTINCT city) > 1 ORDER BY customer_id LIMIT 20
  `, [orgId]);
  const bundles = await sql.query<{ n: number }>(`
    SELECT count(*)::integer AS n FROM staging.flat_sales WHERE org_id = $1 AND product_ids LIKE '%|%'
  `, [orgId]);
  const normalized = await answerQuestion(sql, orgId, { question: "revenue_by_city" });
  return { flat: flat.rows, normalized: normalized.rows, conflictingCities: conflicts.rows, bundledRows: bundles.rows[0].n };
}
