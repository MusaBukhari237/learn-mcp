CREATE TABLE customers (
  org_id text NOT NULL, customer_id text NOT NULL,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  email text NOT NULL, city text NOT NULL,
  PRIMARY KEY (org_id, customer_id), UNIQUE (org_id, email)
);
CREATE TABLE categories (
  org_id text NOT NULL, category_id text NOT NULL,
  name text NOT NULL, PRIMARY KEY (org_id, category_id), UNIQUE (org_id, name)
);
CREATE TABLE products (
  org_id text NOT NULL, product_id text NOT NULL,
  category_id text NOT NULL, name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  catalog_price_cents integer NOT NULL CHECK (catalog_price_cents >= 0),
  PRIMARY KEY (org_id, product_id),
  FOREIGN KEY (org_id, category_id) REFERENCES categories
);
CREATE TABLE orders (
  org_id text NOT NULL, order_id text NOT NULL, customer_id text NOT NULL,
  ordered_on date NOT NULL,
  PRIMARY KEY (org_id, order_id),
  FOREIGN KEY (org_id, customer_id) REFERENCES customers
);
CREATE TABLE order_items (
  org_id text NOT NULL, order_id text NOT NULL, line_no integer NOT NULL CHECK (line_no > 0),
  product_id text NOT NULL, quantity integer NOT NULL CHECK (quantity BETWEEN 1 AND 10000),
  unit_price_cents integer NOT NULL CHECK (unit_price_cents >= 0),
  PRIMARY KEY (org_id, order_id, line_no),
  FOREIGN KEY (org_id, order_id) REFERENCES orders,
  FOREIGN KEY (org_id, product_id) REFERENCES products
);
CREATE INDEX orders_page ON orders (org_id, ordered_on DESC, order_id DESC);

-- The oldest import is the verified source for the demo's customer master.
INSERT INTO customers
SELECT DISTINCT ON (org_id, customer_id) org_id, customer_id, customer_name, email, city
FROM staging.order_headers ORDER BY org_id, customer_id, ordered_on, order_id;

INSERT INTO categories
SELECT DISTINCT org_id, lower(replace(category_name, ' ', '-')), category_name
FROM staging.order_lines;
INSERT INTO products
SELECT DISTINCT ON (org_id, product_id)
       org_id, product_id, lower(replace(category_name, ' ', '-')), product_name, unit_price_cents
FROM staging.order_lines ORDER BY org_id, product_id, order_id DESC, line_no;
INSERT INTO orders SELECT org_id, order_id, customer_id, ordered_on FROM staging.order_headers;
INSERT INTO order_items
SELECT org_id, order_id, line_no, product_id, quantity, unit_price_cents FROM staging.order_lines;

DROP TABLE staging.order_lines, staging.order_headers, staging.atomic_sales;
