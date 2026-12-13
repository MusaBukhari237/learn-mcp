-- Repeatable privilege migration. A child Neon branch may inherit the former
-- connector's grants and migrations ledger from its parent.
DO $$
DECLARE
  connector text := current_setting('stockroom.connector_role');
  previous text;
  vector_function regprocedure;
  sales_tables text := 'public.customers, public.categories, public.products, public.orders, public.order_items, public.company_settings, public.company_playbooks, public.policy_documents, public.policy_passages, public.imports, public.import_rows, public.reports, public.report_totals, public.event_outbox, public.audit_log, staging.flat_sales';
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

  -- Migration 0006 withdrew EXECUTE on new functions from PUBLIC, so the connector gets exactly the
  -- functions of the vector extension (the <=> operator and friends), and nothing else.
  FOR vector_function IN SELECT p.oid::regprocedure FROM pg_proc p
    JOIN pg_depend d ON d.objid = p.oid AND d.deptype = 'e'
    JOIN pg_extension e ON e.oid = d.refobjid AND e.extname = 'vector'
  LOOP
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO %I', vector_function, connector);
  END LOOP;
  EXECUTE format('GRANT SELECT ON %s TO %I', sales_tables, connector);
  EXECUTE format('GRANT INSERT ON public.orders, public.order_items TO %I', connector);
  EXECUTE format('GRANT INSERT, UPDATE ON public.company_settings, public.company_playbooks TO %I', connector);
  EXECUTE format('GRANT INSERT, UPDATE ON public.imports, public.import_rows TO %I', connector);
  EXECUTE format('GRANT INSERT, UPDATE ON public.reports, public.report_totals TO %I', connector);
  -- An event is appended once and never edited. The only change the connector may make is to mark it published.
  EXECUTE format('GRANT INSERT ON public.event_outbox TO %I', connector);
  EXECUTE format('GRANT UPDATE (published_at) ON public.event_outbox TO %I', connector);
  EXECUTE format('GRANT EXECUTE ON FUNCTION public.billing_route(text) TO %I',connector);
  EXECUTE format('GRANT SELECT,INSERT ON public.billing_events,public.billing_sessions,public.billing_plans TO %I',connector);
  EXECUTE format('GRANT UPDATE (subscription_id) ON public.billing_sessions TO %I',connector);
  EXECUTE format('GRANT UPDATE ON public.billing_plans TO %I',connector);
  -- The audit log is append-only for the connector: it can add a row and read rows, nothing else.
  EXECUTE format('GRANT INSERT ON public.audit_log TO %I', connector);
  EXECUTE format('GRANT INSERT, UPDATE, DELETE ON public.policy_documents, public.policy_passages TO %I', connector);
END
$$;
