-- A password is set out of band after the migration, never stored in SQL.
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'stockroom_step16_connector') THEN
    CREATE ROLE stockroom_step16_connector NOLOGIN NOINHERIT NOBYPASSRLS;
  END IF;
END
$$;
GRANT USAGE ON SCHEMA staging TO stockroom_step16_connector;
GRANT SELECT ON customers, categories, products, orders, order_items, staging.flat_sales
TO stockroom_step16_connector;
