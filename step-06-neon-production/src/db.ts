import { Client } from "pg";

export interface Sql {
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export type CompanySql = <T>(fn: (sql: Sql, orgId: string) => Promise<T>) => Promise<T>;

export function postgres(connectionString: string) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  client.on("error", () => console.warn("Stockroom Postgres connection ended unexpectedly."));
  return client;
}

const tenantSetting = "SELECT set_config('app.tenant_id', $1, true)";

export async function inTenant<T>(sql: Sql, orgId: string, fn: (sql: Sql, orgId: string) => Promise<T>) {
  await sql.query(tenantSetting, [orgId]);
  return fn(sql, orgId);
}

export function forTenant(connectionString: string, ctx: { orgId: string }): CompanySql {
  return async (fn) => {
    const client = postgres(connectionString);
    try {
      await client.connect();
      await client.query("BEGIN");
      try {
        const result = await inTenant(client, ctx.orgId, fn);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    } finally {
      await client.end();
    }
  };
}
