-- Repeatable privilege migration. A child Neon branch may inherit the former
-- connector's grants and migrations ledger from its parent.
DO $$
DECLARE
  connector text := current_setting('stockroom.connector_role');
  previous text;
  sales_tables text := 'public.customers, public.categories, public.products, public.orders, public.order_items, public.company_settings, staging.flat_sales';
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = connector) THEN
    EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOBYPASSRLS', connector);
  END IF;

  IF EXISTS (SELECT FROM pg_roles r WHERE rolname = connector AND
    (rolinherit OR rolbypassrls OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR
      EXISTS (SELECT FROM pg_auth_members m WHERE m.member = r.oid))) THEN
    RAISE EXCEPTION 'Stockroom connector has unexpected privileges';
  END IF;

  FOR previous IN SELECT rolname FROM pg_roles
    WHERE rolname ~ '^stockroom_step[0-9]{2}_connector$' AND rolname <> connector
  LOOP
    EXECUTE format('REVOKE ALL ON %s FROM %I', sales_tables, previous);
    EXECUTE format('REVOKE USAGE ON SCHEMA staging FROM %I', previous);
  END LOOP;

  EXECUTE format('GRANT USAGE ON SCHEMA public, staging TO %I', connector);
  EXECUTE format('GRANT SELECT ON %s TO %I', sales_tables, connector);
  EXECUTE format('GRANT INSERT ON public.orders, public.order_items TO %I', connector);
  EXECUTE format('GRANT INSERT, UPDATE ON public.company_settings TO %I', connector);
END
$$;
