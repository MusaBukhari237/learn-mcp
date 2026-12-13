import { z } from "zod";
import { postgres, type Connection } from "../src/db.ts";
import { runMigrations, type MigrationDb } from "./migration-runner.ts";

// Runs the same numbered migrations on every tenant database: the shared one and each dedicated
// one. A dedicated company that missed a migration would break the day a tool needs it, so
// there is one command for all of them, and it stops at the first failure.

export const tenantDatabasesSchema = z.record(z.string().regex(/^[a-z0-9-]{1,40}$/), z.object({
  url: z.string().min(1),
  demoOrgs: z.array(z.string().min(1)).optional(),
})).refine((value) => "shared" in value, "The list must name the shared database as \"shared\".");

export type TenantDatabases = z.infer<typeof tenantDatabasesSchema>;

export async function migrateEverywhere(
  databases: TenantDatabases,
  open: (url: string) => Promise<MigrationDb & Pick<Connection, "close">>,
) {
  const done: string[] = [];
  for (const [name, { url, demoOrgs }] of Object.entries(databases)) {
    const db = await open(url);
    try {
      await runMigrations(db, { demoOrgs });
      done.push(name);
    } finally {
      await db.close();
    }
  }
  return done;
}

export async function openPostgres(url: string) {
  const client = postgres(url);
  await client.connect();
  return {
    query: client.query.bind(client) as MigrationDb["query"],
    exec: (text: string) => client.query(text),
    close: () => client.end(),
  };
}
