DO $$
DECLARE r text := current_setting('stockroom.connector_role');
BEGIN
 IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname=r) THEN EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOBYPASSRLS',r); END IF;
 IF EXISTS(SELECT FROM pg_roles WHERE rolname=r AND (rolsuper OR rolbypassrls OR rolinherit OR rolcreaterole OR rolcreatedb OR oid IN (SELECT member FROM pg_auth_members))) THEN RAISE EXCEPTION 'Unsafe database role'; END IF;
 REVOKE CREATE ON SCHEMA public FROM PUBLIC;
 EXECUTE format('GRANT USAGE ON SCHEMA public TO %I',r);
 EXECUTE format('GRANT SELECT ON preferences,suppliers,products,movements,purchase_orders,po_lines,audit_log TO %I',r);
 EXECUTE format('GRANT INSERT ON purchase_orders,po_lines,movements,audit_log TO %I',r);
 EXECUTE format('GRANT UPDATE(status) ON purchase_orders TO %I',r);
END $$;
