CREATE SCHEMA staging;
CREATE TABLE staging.flat_sales (
  org_id text NOT NULL,
  order_id text NOT NULL,
  source_line integer NOT NULL CHECK (source_line > 0),
  ordered_on date NOT NULL,
  customer_id text NOT NULL,
  customer_name text NOT NULL,
  email text NOT NULL,
  city text NOT NULL,
  product_ids text NOT NULL,
  product_names text NOT NULL,
  category_names text NOT NULL,
  quantities text NOT NULL,
  prices_cents text NOT NULL,
  PRIMARY KEY (org_id, order_id, source_line)
);

-- Two sales a month per company. Source line 1 includes a bundled cell in January.
INSERT INTO staging.flat_sales
SELECT org, prefix || '-order-' || lpad(n::text, 2, '0'), 1,
       date '2026-01-02' + ((n - 1) * interval '15 days'),
       prefix || '-customer', customer, prefix || '@example.com',
       CASE WHEN n = 2 AND org = 'demo-harbor' THEN 'Oakland' ELSE city END,
       CASE WHEN n = 1 THEN prefix || '-cooler|' || prefix || '-tape' ELSE prefix || '-cooler' END,
       CASE WHEN n = 1 THEN 'Cold-chain carrier|Packing tape' ELSE 'Cold-chain carrier' END,
       CASE WHEN n = 1 THEN 'Cold chain|Packing' ELSE 'Cold chain' END,
       CASE WHEN n = 1 THEN '2|12' ELSE (2 + n % 5)::text END,
       CASE WHEN n = 1 THEN '8500|275' ELSE '8500' END
FROM (VALUES ('demo-harbor', 'harbor', 'Harbor Clinics', 'Richmond'),
             ('demo-ridge', 'ridge', 'Ridge Grocers', 'Boulder'))
     AS company(org, prefix, customer, city)
CROSS JOIN generate_series(1, 24) AS sample(n)
-- A dedicated tenant database holds only its own company: the runner names the demo companies
-- this database may hold in stockroom.demo_orgs. Unset means both, as in the earlier steps.
WHERE org = ANY (string_to_array(coalesce(nullif(current_setting('stockroom.demo_orgs', true), ''), 'demo-harbor,demo-ridge'), ','));

INSERT INTO staging.flat_sales
SELECT org_id, order_id, 2, ordered_on, customer_id, customer_name, email, city,
       replace(product_ids, '-cooler', '-tape'), 'Packing tape', 'Packing', '4', '275'
FROM staging.flat_sales WHERE source_line = 1 AND extract(day FROM ordered_on) = 17
  AND extract(month FROM ordered_on) = 1;
