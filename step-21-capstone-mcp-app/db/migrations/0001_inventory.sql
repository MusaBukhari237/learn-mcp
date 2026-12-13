CREATE TABLE preferences(org_id text PRIMARY KEY, currency text NOT NULL DEFAULT 'PKR' CHECK(currency ~ '^[A-Z]{3}$'));
CREATE TABLE suppliers(org_id text NOT NULL, code text NOT NULL, name text NOT NULL, terms text NOT NULL, PRIMARY KEY(org_id,code));
CREATE TABLE products(org_id text NOT NULL, sku text NOT NULL, name text NOT NULL,
 supplier text NOT NULL, cost int NOT NULL CHECK(cost BETWEEN 0 AND 100000000), reorder_at int NOT NULL CHECK(reorder_at>=0),
 target int NOT NULL CHECK(target>reorder_at), PRIMARY KEY(org_id,sku), FOREIGN KEY(org_id,supplier) REFERENCES suppliers);
CREATE TABLE purchase_orders(org_id text NOT NULL, po_id uuid NOT NULL, supplier text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','received','cancelled')),
 author text NOT NULL, note text NOT NULL, created timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,po_id),
 FOREIGN KEY(org_id,supplier) REFERENCES suppliers);
CREATE TABLE po_lines(org_id text NOT NULL, po_id uuid NOT NULL, sku text NOT NULL, quantity int NOT NULL CHECK(quantity BETWEEN 1 AND 10000),
 price int NOT NULL CHECK(price>=0), PRIMARY KEY(org_id,po_id,sku), FOREIGN KEY(org_id,po_id) REFERENCES purchase_orders,
 FOREIGN KEY(org_id,sku) REFERENCES products);
CREATE TABLE movements(org_id text NOT NULL, movement_id bigint GENERATED ALWAYS AS IDENTITY, sku text NOT NULL,
 units int NOT NULL CHECK(units<>0), po_id uuid, booked timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(org_id,movement_id),
 FOREIGN KEY(org_id,sku) REFERENCES products, FOREIGN KEY(org_id,po_id,sku) REFERENCES po_lines,
 UNIQUE(org_id,po_id,sku));
CREATE INDEX movement_balance ON movements(org_id,sku);
CREATE INDEX latest_orders ON purchase_orders(org_id,created DESC);
CREATE TABLE audit_log(org_id text NOT NULL,id bigint GENERATED ALWAYS AS IDENTITY,at timestamptz DEFAULT now(),user_id text NOT NULL,
 actor text NOT NULL, request_id uuid NOT NULL,tool text NOT NULL,outcome text NOT NULL,error_type text,duration_ms int NOT NULL,PRIMARY KEY(org_id,id));
DO $$
DECLARE t text;
BEGIN
 FOREACH t IN ARRAY ARRAY['preferences','suppliers','products','purchase_orders','po_lines','movements','audit_log'] LOOP
  EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY',t);
  EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY',t);
  EXECUTE format('CREATE POLICY tenant_only ON %I USING (org_id=current_setting(''app.tenant_id'',true)) WITH CHECK (org_id=current_setting(''app.tenant_id'',true))',t);
 END LOOP;
END $$;
