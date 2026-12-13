-- The tenant registry: which isolation tier each company is on. A company with no row is on the
-- shared tier. An enterprise company names the Hyperdrive binding that reaches its own database.
-- It lives in the auth database because the server must know the tier before it opens any
-- business database.
CREATE TABLE "tenants" (
  "org_id" TEXT PRIMARY KEY REFERENCES "organization" ("id") ON DELETE CASCADE,
  "tier" TEXT NOT NULL DEFAULT 'shared' CHECK ("tier" IN ('shared', 'enterprise')),
  "database_binding" TEXT,
  "created_at" INTEGER NOT NULL DEFAULT (unixepoch()),
  CHECK (
    ("tier" = 'shared' AND "database_binding" IS NULL)
    OR ("tier" = 'enterprise' AND "database_binding" IS NOT NULL AND "database_binding" GLOB 'HYPERDRIVE_[A-Z0-9_]*' AND "database_binding" <> 'HYPERDRIVE')
  )
);
