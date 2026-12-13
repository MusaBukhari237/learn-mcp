-- Imports already in flight keep their IDs and can still be retried by ID.
ALTER TABLE imports ADD COLUMN idempotency_key uuid;
ALTER TABLE imports ADD CONSTRAINT imports_user_idempotency_key
  UNIQUE (org_id, user_id, idempotency_key);
