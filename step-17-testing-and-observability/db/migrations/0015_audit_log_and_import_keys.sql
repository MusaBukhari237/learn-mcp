-- Step 16: an append-only audit log of tool calls, and a stable idempotency key for imports.
--
-- The audit log records who called which tool, when, with what result. It holds no arguments, no tokens and no
-- text a person typed, only identifiers and short fixed words, so it can be read by a company admin without
-- exposing anything the admin could not already see. The connector can add rows and read them, never change or
-- delete one: a row, once written, stays.
CREATE TABLE audit_log (
  org_id text NOT NULL,
  id bigint GENERATED ALWAYS AS IDENTITY,
  at timestamptz NOT NULL DEFAULT now(),
  user_id text NOT NULL,
  -- 'user' for a call made by a signed-in person, 'service' for work that has no person behind it (a schedule).
  actor text NOT NULL DEFAULT 'user' CHECK (actor IN ('user', 'service')),
  request_id uuid NOT NULL,
  tool text NOT NULL CHECK (length(tool) BETWEEN 1 AND 64),
  outcome text NOT NULL CHECK (outcome IN ('ok', 'error', 'refused', 'needs_confirmation', 'cancelled')),
  -- A short class of failure ("validation", "forbidden", "rate_limited"), never a message.
  error_type text CHECK (error_type IS NULL OR length(error_type) <= 40),
  duration_ms integer NOT NULL CHECK (duration_ms >= 0),
  PRIMARY KEY (org_id, id)
);

CREATE INDEX audit_log_recent ON audit_log (org_id, id DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON audit_log FROM CURRENT_USER, PUBLIC;

-- An import is identified by a key the first request carries, so a repeated request (the answer to the first one
-- was lost) finds the import it already made. Old rows get their own ID as their key.
ALTER TABLE imports NO FORCE ROW LEVEL SECURITY;
ALTER TABLE imports ALTER COLUMN idempotency_key TYPE text USING idempotency_key::text;
UPDATE imports SET idempotency_key = import_id::text WHERE idempotency_key IS NULL;
ALTER TABLE imports ALTER COLUMN idempotency_key SET DEFAULT gen_random_uuid()::text;
ALTER TABLE imports ALTER COLUMN idempotency_key SET NOT NULL;
ALTER TABLE imports ADD CONSTRAINT imports_idempotency_key_length CHECK (length(idempotency_key) BETWEEN 8 AND 80);
ALTER TABLE imports FORCE ROW LEVEL SECURITY;

-- A report waiting for approval records who approved it. If that person loses their authority before the approval
-- reaches the Workflow, another current admin may replace it. The replaced approval's ID is kept here, so a late
-- event for it is recognised as old news and ignored, never mistaken for the current approval or for a forgery.
ALTER TABLE reports ADD COLUMN superseded_approval_ids uuid[] NOT NULL DEFAULT '{}';
