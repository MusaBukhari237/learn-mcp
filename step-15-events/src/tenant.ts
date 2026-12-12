import { z } from "zod";

// The tenant module: who is calling, for which company, with which role, on which
// isolation tier. It is resolved once per request from the verified token and the
// membership table, then handed to every handler. Nothing the model sends can change it.

const idPart = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/);
const role = z.enum(["owner", "admin", "member"]);
export const tierSchema = z.enum(["shared", "enterprise"]);
export type Tier = z.infer<typeof tierSchema>;

// The binding name of a dedicated company's own Hyperdrive config, for example HYPERDRIVE_DEDICATED_1.
// It can never be HYPERDRIVE itself, which is the shared database.
export const databaseBindingSchema = z.string().regex(/^HYPERDRIVE_[A-Z0-9_]{1,40}$/);

const identity = z.object({
  userId: idPart,
  orgId: idPart,
  role,
  tier: tierSchema,
  databaseBinding: databaseBindingSchema.nullable(),
});

const consistentTier = (value: { tier: Tier; databaseBinding: string | null }) =>
  (value.tier === "enterprise") === (value.databaseBinding !== null);

export const principalSchema = identity.refine(consistentTier, "An enterprise company needs a database binding.");
export type Principal = z.infer<typeof principalSchema>;

export const tenantContextSchema = identity.extend({ requestId: z.uuid() })
  .refine(consistentTier, "An enterprise company needs a database binding.");
export type TenantContext = z.infer<typeof tenantContextSchema>;

/** Who the user is in this company right now, or null when they are not a member. Reads the primary database. */
export async function getPrincipal(db: D1Database, userId: string, orgId: string): Promise<Principal | null> {
  const row = await db.withSession("first-primary").prepare(`
    SELECT m."role" AS role, t."tier" AS tier, t."database_binding" AS databaseBinding
    FROM "member" m
    LEFT JOIN "tenants" t ON t."org_id" = m."organizationId"
    WHERE m."userId" = ? AND m."organizationId" = ?
  `).bind(userId, orgId).first<{ role: string; tier: string | null; databaseBinding: string | null }>();
  if (!row) return null;
  const parsed = principalSchema.safeParse({
    userId, orgId, role: row.role, tier: row.tier ?? "shared", databaseBinding: row.databaseBinding,
  });
  return parsed.success ? parsed.data : null;
}

export function withRequestId(principal: Principal): TenantContext {
  return { ...principal, requestId: crypto.randomUUID() };
}

export const canAdminister = (ctx: Pick<TenantContext, "role">) => ctx.role === "owner" || ctx.role === "admin";

// ---- Tenant-scoped names -------------------------------------------------------------------
// Every key, object name, cache entry and log field starts with the company, built here and
// nowhere else, so two companies can never share an entry.

const keyPart = z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/, "A key part may not contain ':' or whitespace.");

/** `org:<orgId>:<part>:...`, for Workers KV, caches and logs. */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]) {
  if (parts.length === 0) throw new Error("A tenant key needs at least one part.");
  return ["org", idPart.parse(ctx.orgId), ...parts.map((part) => keyPart.parse(part))].join(":");
}

export function belongsToTenant(ctx: Pick<TenantContext, "orgId">, key: string) {
  return key.startsWith(`org:${idPart.parse(ctx.orgId)}:`);
}

/** The Durable Object name for one user's state, or for company-wide state. Never built from tool input. */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId" | "userId">, scope: "user" | "company" = "user") {
  const org = `org:${idPart.parse(ctx.orgId)}`;
  return scope === "company" ? org : `${org}:user:${idPart.parse(ctx.userId)}`;
}

/** The company and user carried by every queue message, Workflow run, task and event. */
export const tenantEnvelopeSchema = z.object({ orgId: idPart, userId: idPart, requestId: z.uuid() });
export type TenantEnvelope = z.infer<typeof tenantEnvelopeSchema>;

export function toEnvelope(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return { orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId };
}

/** A handler calls this first. A malformed envelope, or one for another company, is refused. */
export function openEnvelope(value: unknown, expectedOrgId?: string): TenantEnvelope {
  const envelope = tenantEnvelopeSchema.parse(value);
  if (expectedOrgId !== undefined && envelope.orgId !== expectedOrgId) {
    throw new Error("This message belongs to another company.");
  }
  return envelope;
}
