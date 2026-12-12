CREATE TABLE reports (
  org_id text NOT NULL,
  run_id uuid NOT NULL,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  year integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN
    ('queued', 'reading_orders', 'calculating_totals', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  order_count integer NOT NULL DEFAULT 0 CHECK (order_count >= 0),
  summary jsonb CHECK (summary IS NULL OR jsonb_typeof(summary) = 'object'),
  reason text,
  approver_id text,
  approval_id uuid,
  approval_request_id uuid,
  PRIMARY KEY (org_id, run_id),
  CHECK ((approval_id IS NULL) = (approver_id IS NULL)),
  CHECK ((approval_id IS NULL) = (approval_request_id IS NULL)),
  CHECK (phase <> 'published' OR (approval_id IS NOT NULL AND summary IS NOT NULL))
);

CREATE TABLE report_totals (
  org_id text NOT NULL,
  run_id uuid NOT NULL,
  dimension text NOT NULL CHECK (dimension IN ('month', 'product', 'customer')),
  group_key text NOT NULL,
  amount numeric(30, 0) NOT NULL CHECK (amount >= 0),
  PRIMARY KEY (org_id, run_id, dimension, group_key),
  FOREIGN KEY (org_id, run_id) REFERENCES reports (org_id, run_id)
);

ALTER TABLE reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON reports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE report_totals ENABLE ROW LEVEL SECURITY;
ALTER TABLE report_totals FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON report_totals
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON reports, report_totals FROM CURRENT_USER, PUBLIC;
