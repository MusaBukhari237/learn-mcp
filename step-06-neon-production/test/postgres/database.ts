import { PGlite } from "@electric-sql/pglite";
import { runMigrations } from "../../scripts/migration-runner";

export async function createDatabase() {
  const db = await PGlite.create();
  await runMigrations(db);
  return db;
}
