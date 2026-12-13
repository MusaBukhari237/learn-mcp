-- Step 14: a report covers a period of whole months (not only a calendar year), and a report can be an
-- MCP task. The task handle is the report's run ID, which is also the Workflow instance ID, so the
-- row below is the one durable record a tasks/get answer is built from.

ALTER TABLE reports
  ADD COLUMN period_start date,
  ADD COLUMN period_end date;

-- Every step 13 report was a calendar year.
UPDATE reports SET period_start = make_date(year, 1, 1), period_end = make_date(year, 12, 31);

ALTER TABLE reports
  ALTER COLUMN period_start SET NOT NULL,
  ALTER COLUMN period_end SET NOT NULL,
  ADD CONSTRAINT reports_period_check CHECK (
    period_start = date_trunc('month', period_start::timestamp)::date
    AND period_end = (date_trunc('month', period_end::timestamp) + interval '1 month' - interval '1 day')::date
    AND period_end >= period_start
    AND period_end - period_start < 1830
    AND period_start >= DATE '2000-01-01' AND period_end <= DATE '2100-12-31'),
  DROP COLUMN year;

ALTER TABLE reports
  DROP CONSTRAINT reports_phase_check,
  ADD CONSTRAINT reports_phase_check CHECK (phase IN
    ('queued', 'awaiting_confirmation', 'reading_orders', 'calculating_totals', 'awaiting_approval',
     'published', 'refused', 'expired', 'failed', 'cancelled'));

ALTER TABLE reports
  -- True when the report was started as an MCP task. Only those runs may be read through tasks/get.
  ADD COLUMN as_task boolean NOT NULL DEFAULT false,
  -- A report longer than twelve months is confirmed by the person who started it before any order is read.
  ADD COLUMN confirmation_required boolean NOT NULL DEFAULT false,
  ADD COLUMN estimated_orders integer NOT NULL DEFAULT 0 CHECK (estimated_orders >= 0),
  ADD COLUMN confirmation_id uuid,
  ADD COLUMN confirmation_request_id uuid,
  ADD COLUMN created_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT reports_confirmation_check CHECK (
    (confirmation_id IS NULL) = (confirmation_request_id IS NULL)
    AND (confirmation_id IS NULL OR confirmation_required)),
  ADD CONSTRAINT reports_task_check CHECK (NOT confirmation_required OR as_task);

-- A task's lastUpdatedAt must move whenever its report does, whichever statement moved it.
CREATE FUNCTION reports_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER reports_touch BEFORE UPDATE ON reports FOR EACH ROW EXECUTE FUNCTION reports_touch();
