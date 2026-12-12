CREATE TABLE staging.atomic_sales AS
SELECT f.org_id, f.order_id,
       row_number() OVER (PARTITION BY f.org_id, f.order_id ORDER BY source_line, item.ordinality)::integer AS line_no,
       f.ordered_on, f.customer_id, f.customer_name, f.email, f.city,
       item.product_id, item.product_name, item.category_name,
       item.quantity::integer, item.price::integer AS unit_price_cents
FROM staging.flat_sales f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_ids, '|'), string_to_array(f.product_names, '|'),
  string_to_array(f.category_names, '|'), string_to_array(f.quantities, '|'),
  string_to_array(f.prices_cents, '|')
) WITH ORDINALITY AS item(product_id, product_name, category_name, quantity, price, ordinality);
ALTER TABLE staging.atomic_sales ADD PRIMARY KEY (org_id, order_id, line_no);
