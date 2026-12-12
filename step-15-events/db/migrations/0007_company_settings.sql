-- Per-company settings, read through the settings tools and cached in Workers KV.
CREATE TABLE company_settings (
  org_id text PRIMARY KEY,
  currency text NOT NULL DEFAULT 'USD' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month integer NOT NULL DEFAULT 1 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold_cents bigint NOT NULL DEFAULT 100000 CHECK (sales_threshold_cents BETWEEN 0 AND 100000000000),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON company_settings FROM CURRENT_USER, PUBLIC;
