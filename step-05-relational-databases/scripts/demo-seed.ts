import type { Sql } from "../src/db.ts";

const tables = {
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, category_id, name, catalog_price_cents",
  orders: "order_id, customer_id, ordered_on",
  order_items: "order_id, line_no, product_id, quantity, unit_price_cents",
  "staging.flat_sales": "order_id, source_line, ordered_on, customer_id, customer_name, email, city, product_ids, product_names, category_names, quantities, prices_cents",
} as const;

export async function seedDemo(sql: Sql, source: string, target: string) {
  for (const [table, columns] of Object.entries(tables)) {
    await sql.query(`INSERT INTO ${table} (org_id, ${columns})
      SELECT $2, ${columns} FROM ${table} WHERE org_id = $1 ON CONFLICT DO NOTHING`, [source, target]);
  }
}
