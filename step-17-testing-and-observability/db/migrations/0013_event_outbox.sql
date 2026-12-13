-- Step 15: the transactional outbox. An event is written in the same transaction as the change that
-- caused it, so a rolled-back order never announces itself and a committed order never loses its event.
-- Poll reads this table, and a publisher turns unpublished rows into queue messages for webhook delivery.
CREATE TABLE event_outbox (
  org_id text NOT NULL,
  -- Position in the company's event stream. Together with txid it is the cursor a client keeps.
  seq bigint GENERATED ALWAYS AS IDENTITY,
  -- The transaction that wrote the row. A poll only returns rows from transactions that are over, in
  -- (txid, seq) order, so a slow transaction can never publish an event behind a client's cursor.
  txid bigint NOT NULL DEFAULT txid_current(),
  event_id uuid NOT NULL,
  name text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  occurred_at timestamptz NOT NULL DEFAULT now(),
  data jsonb NOT NULL CHECK (jsonb_typeof(data) = 'object'),
  -- The envelope of the request that caused the event, or a service identity for work with no person behind it.
  user_id text NOT NULL,
  request_id uuid NOT NULL,
  -- One event per fact: an order announces itself once, a month crosses a given target once.
  dedupe_key text NOT NULL,
  published_at timestamptz,
  PRIMARY KEY (org_id, event_id),
  UNIQUE (org_id, dedupe_key),
  UNIQUE (org_id, seq)
);

CREATE INDEX event_outbox_unpublished ON event_outbox (org_id, txid, seq) WHERE published_at IS NULL;
CREATE INDEX event_outbox_position ON event_outbox (org_id, txid, seq);

ALTER TABLE event_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE event_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON event_outbox
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

REVOKE TRUNCATE ON event_outbox FROM CURRENT_USER, PUBLIC;
