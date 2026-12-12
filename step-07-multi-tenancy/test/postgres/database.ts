import { PGlite } from "@electric-sql/pglite";
import { runMigrations, type MigrationOptions } from "../../scripts/migration-runner";

/** A fresh Postgres in WebAssembly with every migration applied, as the owner. */
export async function createDatabase(options?: MigrationOptions) {
  const db = await PGlite.create();
  await runMigrations(db, options);
  return db;
}

/** Settings rows for the given companies, so cross-company writes have something to hit. */
export async function seedSettings(db: PGlite, orgIds: string[]) {
  for (const org of orgIds) {
    await db.query("INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'seed') ON CONFLICT DO NOTHING", [org]);
  }
}
