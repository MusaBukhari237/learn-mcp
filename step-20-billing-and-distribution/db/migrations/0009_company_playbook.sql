-- Per-company playbook (step 10): the sales target, product terms and sign-off steps that the
-- server turns into that company's own skill. It is plain data. The skill puts it inside a
-- fixed template as quoted values, never as instructions, and the limits below keep it small.
CREATE TABLE company_playbooks (
  org_id text PRIMARY KEY,
  monthly_target_cents bigint CHECK (monthly_target_cents BETWEEN 0 AND 100000000000),
  product_terms jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(product_terms) = 'array' AND jsonb_array_length(product_terms) <= 10),
  sign_off_steps jsonb NOT NULL DEFAULT '[]'::jsonb
    CHECK (jsonb_typeof(sign_off_steps) = 'array' AND jsonb_array_length(sign_off_steps) <= 6),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- Demo playbooks, loaded before row-level security is switched on (the owner is bound by a forced
-- policy afterwards). A dedicated database holds only its own company, as in migration 0001.
INSERT INTO company_playbooks (org_id, monthly_target_cents, product_terms, sign_off_steps, updated_by)
SELECT org, target, terms::jsonb, steps::jsonb, 'seed'
FROM (VALUES
  ('demo-harbor', 80000,
   '[{"product":"Cold-chain carrier","term":"Net 30 days. Minimum order of 2 units."},{"product":"Packing tape","term":"Sold by the case of 12. No returns once opened."}]',
   '["The account manager drafts the review.","The clinic operations lead signs off any discount above 10 percent."]'),
  ('demo-ridge', 120000,
   '[{"product":"Cold-chain carrier","term":"Net 15 days. Free delivery above 5 units."},{"product":"Packing tape","term":"Sold by the roll. Returns accepted within 7 days."}]',
   '["The store manager prepares the review.","The regional buyer approves any order above 500 dollars.","Finance confirms the month-end total."]')
) AS demo(org, target, terms, steps)
WHERE org = ANY (string_to_array(coalesce(nullif(current_setting('stockroom.demo_orgs', true), ''), 'demo-harbor,demo-ridge'), ','));

ALTER TABLE company_playbooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbooks FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbooks
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
REVOKE TRUNCATE ON company_playbooks FROM CURRENT_USER, PUBLIC;
