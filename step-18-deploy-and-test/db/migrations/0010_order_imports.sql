CREATE TABLE imports (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  csv_hash text NOT NULL,
  total_rows integer NOT NULL CHECK (total_rows BETWEEN 1 AND 500),
  refused_reason text,
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id text NOT NULL,
  import_id uuid NOT NULL,
  row_no integer NOT NULL CHECK (row_no BETWEEN 1 AND 500),
  fields jsonb CHECK (fields IS NULL OR jsonb_typeof(fields) = 'array'),
  order_id text,
  failure text,
  PRIMARY KEY (org_id, import_id, row_no),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id),
  CHECK ((fields IS NOT NULL AND order_id IS NULL AND failure IS NULL) OR
         (fields IS NULL AND ((order_id IS NOT NULL) <> (failure IS NOT NULL))))
);

ALTER TABLE imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON import_rows
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON imports, import_rows FROM CURRENT_USER, PUBLIC;
