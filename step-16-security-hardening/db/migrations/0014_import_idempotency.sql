-- Imports already in flight keep their IDs and can still be retried by ID.
-- A branch copied from an earlier step may already have this schema.
ALTER TABLE imports ADD COLUMN IF NOT EXISTS idempotency_key uuid;
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'imports'::regclass AND conname = 'imports_user_idempotency_key'
  ) THEN
    ALTER TABLE imports ADD CONSTRAINT imports_user_idempotency_key
      UNIQUE (org_id, user_id, idempotency_key);
  END IF;
END;
$$;
