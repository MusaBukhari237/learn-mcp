CREATE TABLE billing_sessions (
  org_id text NOT NULL, session_id text PRIMARY KEY, plan text NOT NULL CHECK(plan IN ('team','scale')),
  subscription_id text UNIQUE, opened timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE TABLE billing_plans (
  org_id text PRIMARY KEY, plan text NOT NULL CHECK(plan IN ('free','team','scale')),
  changed bigint NOT NULL, session_id text NOT NULL, cancelled boolean NOT NULL
);
CREATE TABLE billing_events (org_id text NOT NULL, event_id text PRIMARY KEY, created bigint NOT NULL);
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['billing_sessions','billing_plans','billing_events'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
  EXECUTE format('CREATE POLICY tenant_isolation ON %I USING (org_id=current_setting(''app.tenant_id'',true)) WITH CHECK (org_id=current_setting(''app.tenant_id'',true))',t);
 END LOOP;
END $$;

-- A private index has no plan, customer data or connector grants. It only routes verified Stripe IDs.
CREATE TABLE stockroom_admin.billing_routes (external_id text PRIMARY KEY, org_id text NOT NULL);
CREATE FUNCTION stockroom_admin.route_checkout() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN INSERT INTO stockroom_admin.billing_routes VALUES (NEW.session_id,NEW.org_id); END IF;
 IF NEW.subscription_id IS NOT NULL AND OLD.subscription_id IS NULL THEN
  INSERT INTO stockroom_admin.billing_routes VALUES (NEW.subscription_id,NEW.org_id);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION stockroom_admin.route_checkout() FROM PUBLIC;
CREATE TRIGGER route_checkout AFTER INSERT OR UPDATE ON billing_sessions FOR EACH ROW EXECUTE FUNCTION stockroom_admin.route_checkout();
CREATE FUNCTION public.billing_route(text) RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT org_id FROM stockroom_admin.billing_routes WHERE external_id=$1
$$;
REVOKE ALL ON FUNCTION public.billing_route(text) FROM PUBLIC;
