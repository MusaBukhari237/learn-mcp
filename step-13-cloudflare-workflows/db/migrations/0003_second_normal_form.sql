CREATE TABLE staging.order_headers AS
SELECT DISTINCT ON (org_id, order_id)
       org_id, order_id, ordered_on, customer_id, customer_name, email, city
FROM staging.atomic_sales ORDER BY org_id, order_id, line_no;
ALTER TABLE staging.order_headers ADD PRIMARY KEY (org_id, order_id);

CREATE TABLE staging.order_lines AS
SELECT org_id, order_id, line_no, product_id, product_name, category_name, quantity, unit_price_cents
FROM staging.atomic_sales;
ALTER TABLE staging.order_lines ADD PRIMARY KEY (org_id, order_id, line_no);
