import { Client } from "pg";

export interface Sql {
  query<T extends Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: T[] }>;
}

export interface Connection extends Sql {
  close(): Promise<void>;
}

export type Connect = (connectionString: string) => Promise<Connection>;
export type CompanySql = <T>(fn: (sql: Sql, orgId: string) => Promise<T>, options?: { repeatableRead?: boolean }) => Promise<T>;

export function postgres(connectionString: string) {
  const client = new Client({ connectionString, connectionTimeoutMillis: 5000 });
  client.on("error", () => console.warn("Stockroom Postgres connection ended unexpectedly."));
  return client;
}

/** One short-lived connection per tool call. Hyperdrive pools the real ones behind it. */
export const connectPostgres: Connect = async (connectionString) => {
  const client = postgres(connectionString);
  await client.connect();
  return { query: client.query.bind(client) as Sql["query"], close: () => client.end() };
};

const tenantSetting = "SELECT set_config('app.tenant_id', $1, true)";

/** Sets the company for the current transaction only. The one place the setting is written. */
export async function inTenant<T>(sql: Sql, orgId: string, fn: (sql: Sql, orgId: string) => Promise<T>) {
  await sql.query(tenantSetting, [orgId]);
  return fn(sql, orgId);
}

/**
 * Opens a connection, a transaction and the company setting, runs the tool's queries and commits.
 * The company comes from the verified token (the tenant context), never from tool input.
 */
export function forTenant(open: () => Promise<Connection>, ctx: { orgId: string }): CompanySql {
  return async (fn, options) => {
    const connection = await open();
    try {
      await connection.query(options?.repeatableRead ? "BEGIN ISOLATION LEVEL REPEATABLE READ" : "BEGIN");
      try {
        const result = await inTenant(connection, ctx.orgId, fn);
        await connection.query("COMMIT");
        return result;
      } catch (error) {
        await connection.query("ROLLBACK");
        throw error;
      }
    } finally {
      await connection.close();
    }
  };
}

// Only called after Stripe signature and timestamp verification. The route is a hint:
// applyEvent still checks the saved session under the resolved company's RLS.
export async function lookupBillingRoute(sql: Sql, id: string) {
  await sql.query("BEGIN READ ONLY");
  try {
    await sql.query("SELECT set_config('app.billing_lookup', $1, true)", [id]);
    const result = await sql.query<{ org_id: string }>(
      "SELECT org_id FROM billing_routes WHERE external_id=$1", [id]);
    return result.rows[0]?.org_id;
  } finally {
    await sql.query("ROLLBACK");
  }
}
