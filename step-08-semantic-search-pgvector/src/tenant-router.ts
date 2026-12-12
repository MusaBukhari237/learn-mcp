import { connectPostgres, forTenant, type CompanySql, type Connect } from "./db";
import { databaseBindingSchema, type TenantContext } from "./tenant";

export class TenantRoutingError extends Error {}

type Routed = Pick<TenantContext, "orgId" | "tier" | "databaseBinding">;

function connectionStringOf(binding: unknown) {
  const value = (binding as { connectionString?: unknown } | undefined)?.connectionString;
  if (typeof value !== "string" || value === "") throw new TenantRoutingError("This company's database is not available.");
  return value;
}

/**
 * The one place that turns a tenant context into a database. Shared-tier companies use the shared
 * Hyperdrive config. An enterprise company uses its own Hyperdrive config, named in the tenants table.
 * The name is checked against a pattern and can never be the shared binding.
 */
export function databaseFor(env: object, ctx: Routed) {
  const bindings = env as Record<string, unknown>;
  if (ctx.tier === "shared") return connectionStringOf(bindings.HYPERDRIVE);
  const name = databaseBindingSchema.safeParse(ctx.databaseBinding);
  if (!name.success) throw new TenantRoutingError("This company's database is not available.");
  return connectionStringOf(bindings[name.data]);
}

/** What every tool receives. Tools never see the tier, the binding or the connection string. */
export function tenantDb(env: object, ctx: Routed, connect: Connect = connectPostgres): CompanySql {
  return forTenant(async () => connect(databaseFor(env, ctx)), ctx);
}
