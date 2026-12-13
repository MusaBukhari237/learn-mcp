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

-- A signed event has one external ID but no trusted company. No privileged function:
-- a fresh transaction must name the exact key before it can see a single routing row.
CREATE TABLE billing_routes (external_id text PRIMARY KEY, org_id text NOT NULL);
ALTER TABLE billing_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE billing_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY add_route ON billing_routes FOR INSERT
 WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY lookup_route ON billing_routes FOR SELECT
 USING (external_id = current_setting('app.billing_lookup', true)
   AND nullif(current_setting('app.tenant_id', true), '') IS NULL);

CREATE FUNCTION public.route_checkout() RETURNS trigger LANGUAGE plpgsql SECURITY INVOKER SET search_path=pg_catalog AS $$
BEGIN
 IF TG_OP='INSERT' THEN INSERT INTO public.billing_routes VALUES (NEW.session_id,NEW.org_id); END IF;
 IF NEW.subscription_id IS NOT NULL AND OLD.subscription_id IS NULL THEN
  INSERT INTO public.billing_routes VALUES (NEW.subscription_id,NEW.org_id);
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION public.route_checkout() FROM PUBLIC;
CREATE TRIGGER route_checkout AFTER INSERT OR UPDATE ON billing_sessions FOR EACH ROW EXECUTE FUNCTION public.route_checkout();
REVOKE TRUNCATE ON billing_sessions, billing_plans, billing_events, billing_routes FROM CURRENT_USER, PUBLIC;
