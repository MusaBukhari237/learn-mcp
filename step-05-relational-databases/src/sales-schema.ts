export const salesSchema = [
  { name: "customers", columns: ["org_id", "customer_id", "name", "email", "city"], primaryKey: ["org_id", "customer_id"], foreignKeys: [] },
  { name: "categories", columns: ["org_id", "category_id", "name"], primaryKey: ["org_id", "category_id"], foreignKeys: [] },
  { name: "products", columns: ["org_id", "product_id", "category_id", "name", "catalog_price_cents"], primaryKey: ["org_id", "product_id"], foreignKeys: ["(org_id, category_id) → categories"] },
  { name: "orders", columns: ["org_id", "order_id", "customer_id", "ordered_on"], primaryKey: ["org_id", "order_id"], foreignKeys: ["(org_id, customer_id) → customers"] },
  { name: "order_items", columns: ["org_id", "order_id", "line_no", "product_id", "quantity", "unit_price_cents"], primaryKey: ["org_id", "order_id", "line_no"], foreignKeys: ["(org_id, order_id) → orders", "(org_id, product_id) → products"] },
];
