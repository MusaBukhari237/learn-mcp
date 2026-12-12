-- Search by meaning (step 08): policy documents split into one passage per rule, and product
-- descriptions, each with a 1,024-number embedding (the size @cf/baai/bge-m3 produces).
-- Every new table has the company in its key and forced row-level security, exactly like step 06.
CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id text NOT NULL,
  document_id text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,63}$'),
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 160),
  version integer NOT NULL DEFAULT 1,
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id text NOT NULL,
  document_id text NOT NULL,
  line integer NOT NULL CHECK (line > 0),
  content text NOT NULL CHECK (length(content) BETWEEN 1 AND 1000),
  embedding vector(1024) NOT NULL,
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents ON DELETE CASCADE
);

ALTER TABLE products ADD COLUMN description text CHECK (length(description) <= 400);
ALTER TABLE products ADD COLUMN description_embedding vector(1024);

-- One plain sentence per sample product. The migration runs as the table owner, and forced
-- row-level security applies to the owner too, so it is switched off for this one backfill only.
ALTER TABLE products NO FORCE ROW LEVEL SECURITY;
UPDATE products SET description = CASE
  WHEN product_id LIKE '%-cooler' THEN 'Insulated cold-chain carrier that keeps vaccines, medicines and fresh food between 2 and 8 degrees Celsius during delivery.'
  WHEN product_id LIKE '%-tape' THEN 'Heavy-duty packing tape for sealing shipping cartons and pallets.'
  ELSE name END
WHERE description IS NULL;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

DO $$
DECLARE table_name text;
BEGIN
  FOREACH table_name IN ARRAY ARRAY['public.policy_documents', 'public.policy_passages']
  LOOP
    EXECUTE format('ALTER TABLE %s ENABLE ROW LEVEL SECURITY', table_name);
    EXECUTE format('ALTER TABLE %s FORCE ROW LEVEL SECURITY', table_name);
    EXECUTE format('CREATE POLICY tenant_isolation ON %s
      USING (org_id = current_setting(''app.tenant_id'', true))
      WITH CHECK (org_id = current_setting(''app.tenant_id'', true))', table_name);
    EXECUTE format('REVOKE TRUNCATE ON %s FROM CURRENT_USER, PUBLIC', table_name);
  END LOOP;
END
$$;

-- Approximate nearest-neighbour indexes. At a few dozen rows the planner ignores them (see NOTES.md);
-- they start to matter at tens of thousands of passages.
CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
