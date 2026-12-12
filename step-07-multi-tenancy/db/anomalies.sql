-- Update anomaly: one source customer has conflicting city copies.
SELECT customer_id, array_agg(DISTINCT city ORDER BY city) AS cities
FROM staging.flat_sales WHERE org_id = 'demo-harbor'
GROUP BY customer_id HAVING count(DISTINCT city) > 1;

-- Insert anomaly: without an order a new customer would violate the required order key.
SELECT column_name, is_nullable FROM information_schema.columns
WHERE table_schema = 'staging' AND table_name = 'flat_sales' AND column_name = 'order_id';

-- Delete anomaly: preview losing a product's only independent fact with its last sale.
WITH source_product_lines AS (
  SELECT order_id, unnest(string_to_array(product_ids, '|')) AS product_id
  FROM staging.flat_sales WHERE org_id = 'demo-harbor'
)
SELECT product_id, array_agg(DISTINCT order_id) AS only_source_orders
FROM source_product_lines GROUP BY product_id HAVING count(DISTINCT order_id) <= 2;
