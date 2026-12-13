DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['public.customers', 'public.categories', 'public.products',
    'public.orders', 'public.order_items', 'staging.flat_sales']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s
      USING (org_id = current_setting(''app.tenant_id'', true))
      WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', table_name);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM CURRENT_USER, PUBLIC', table_name);
  END LOOP;
END
$$;

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA stockroom_admin FROM PUBLIC;
ALTER DEFAULT PRIVILEGES REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;
