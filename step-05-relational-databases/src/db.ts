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

export function forCompany(connectionString: string, orgId: string): CompanySql {
  return async (fn) => {
    const client = postgres(connectionString);
    try {
      await client.connect();
      await client.query("BEGIN READ ONLY");
      const result = await fn(client, orgId);
      await client.query("COMMIT");
      return result;
    } finally {
      await client.end();
    }
  };
}
