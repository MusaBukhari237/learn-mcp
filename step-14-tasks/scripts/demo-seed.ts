import { inTenant, type Sql } from "../src/db.ts";

const tables = {
  customers: "customer_id, name, email, city",
  categories: "category_id, name",
  products: "product_id, category_id, name, catalog_price_cents, description",
  orders: "order_id, customer_id, ordered_on",
  order_items: "order_id, line_no, product_id, quantity, unit_price_cents",
  "staging.flat_sales": "order_id, source_line, ordered_on, customer_id, customer_name, email, city, product_ids, product_names, category_names, quantities, prices_cents",
} as const;

// Search by meaning embeds the description, so a company seeded before it was copied gets it on the next run.
const conflict = (table: string) => table === "products"
  ? "(org_id, product_id) DO UPDATE SET description = coalesce(products.description, excluded.description)"
  : "DO NOTHING";

export async function seedDemo(sql: Sql, source: string, target: string) {
  const snapshots = await inTenant(sql, source, async (tx) => Promise.all(
    Object.entries(tables).map(async ([table, columns]) => {
      const { rows } = await tx.query<{ records: string }>(`
        SELECT coalesce(jsonb_agg(to_jsonb(source)), '[]'::jsonb)::text AS records
        FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1) source
      `, [source]);
      return { table, columns, records: rows[0].records };
    }),
  ));
  await inTenant(sql, target, async (tx) => {
    for (const { table, columns, records } of snapshots) {
      await tx.query(`INSERT INTO ${table} (org_id, ${columns})
        SELECT $1, ${columns} FROM jsonb_populate_recordset(NULL::${table}, $2::jsonb)
        ON CONFLICT ${conflict(table)}`, [target, records]);
    }
  });
}
