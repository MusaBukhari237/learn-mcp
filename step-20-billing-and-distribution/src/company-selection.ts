import { z } from "zod";

export const selectionInput = z.strictObject({
  organizationId: z.string().min(1).max(128),
  oauth_query: z.string().min(1).max(16_384),
});

function flowKey(query: string) {
  const params = new URLSearchParams(query);
  const challenge = params.get("code_challenge");
  const clientId = params.get("client_id");
  if (!challenge || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !clientId) return null;
  return { challenge, clientId };
}

export async function rememberCompany(
  db: D1Database,
  sessionId: string,
  query: string,
  orgId: string,
) {
  const key = flowKey(query);
  if (!key) return false;
  const now = Date.now();
  await db.batch([
    db.prepare('DELETE FROM "oauth_company_selection" WHERE "expires_at" <= ?').bind(now),
    db.prepare(`
      INSERT INTO "oauth_company_selection" ("session_id", "client_id", "challenge", "org_id", "expires_at")
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT ("session_id", "client_id", "challenge") DO NOTHING
    `).bind(sessionId, key.clientId, key.challenge, orgId, now + 10 * 60_000),
  ]);
  return await readCompany(db, sessionId, query) === orgId;
}

export async function readCompany(db: D1Database, sessionId: string, query: string) {
  const key = flowKey(query);
  if (!key) return null;
  return db.withSession("first-primary").prepare(`
    SELECT "org_id" FROM "oauth_company_selection"
    WHERE "session_id" = ? AND "client_id" = ? AND "challenge" = ? AND "expires_at" > ?
  `).bind(sessionId, key.clientId, key.challenge, Date.now()).first<string>("org_id");
}
