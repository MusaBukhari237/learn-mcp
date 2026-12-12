import { databaseBindingSchema, tierSchema } from "./tenant";
import { TenantRoutingError } from "./tenant-router";

/** Route job bookkeeping even after the starter is removed. This conveys no authority to write orders. */
export async function backgroundRoute(db: D1Database, orgId: string) {
  const row = await db.withSession("first-primary").prepare(`
    SELECT COALESCE(t.tier, 'shared') AS tier, t.database_binding AS "databaseBinding"
    FROM "organization" o LEFT JOIN tenants t ON t.org_id = o.id WHERE o.id = ?
  `).bind(orgId).first<{ tier: string; databaseBinding: string | null }>();
  if (!row) return null;
  const tier = tierSchema.parse(row.tier);
  const { databaseBinding } = row;
  if (tier === "enterprise" ? !databaseBindingSchema.safeParse(databaseBinding).success : databaseBinding !== null) {
    throw new TenantRoutingError("This company's database is not available.");
  }
  return { orgId, tier, databaseBinding };
}
