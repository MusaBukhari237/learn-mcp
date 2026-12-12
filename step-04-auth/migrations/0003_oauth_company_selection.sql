-- A short-lived company selection belongs to one authorization flow and browser session.
CREATE TABLE "oauth_company_selection" (
  "session_id" TEXT NOT NULL REFERENCES "session" ("id") ON DELETE CASCADE,
  "client_id" TEXT NOT NULL,
  "challenge" TEXT NOT NULL,
  "org_id" TEXT NOT NULL REFERENCES "organization" ("id") ON DELETE CASCADE,
  "expires_at" INTEGER NOT NULL,
  PRIMARY KEY ("session_id", "client_id", "challenge")
);

CREATE INDEX oauth_company_selection_expires ON "oauth_company_selection" ("expires_at");
