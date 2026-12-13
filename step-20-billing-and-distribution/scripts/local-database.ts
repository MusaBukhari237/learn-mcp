import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import type { Sql } from "../src/db.ts";
import { connectorRole, runMigrations, type MigrationOptions } from "./migration-runner.ts";

/** Real Postgres in WebAssembly with pgvector and every migration applied. For tests and the retrieval eval. */
export async function createLocalDatabase(options?: MigrationOptions) {
  const db = await PGlite.create({ extensions: { vector } });
  await runMigrations(db, options);
  return db;
}

/** Runs fn in one transaction as the connector role, with the company set for that transaction only. */
export function asConnector(db: PGlite) {
  return <T>(orgId: string, fn: (sql: Sql) => Promise<T>) => db.transaction(async (tx) => {
    await tx.exec(`SET LOCAL ROLE ${connectorRole}`);
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return fn(tx);
  });
}

/** Same, as the database owner (a superuser here), the way seed scripts run. */
export function asOwner(db: PGlite) {
  return <T>(orgId: string, fn: (sql: Sql) => Promise<T>) => db.transaction(async (tx) => {
    await tx.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return fn(tx);
  });
}
