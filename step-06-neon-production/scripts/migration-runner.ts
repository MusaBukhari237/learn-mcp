import { readdir, readFile } from "node:fs/promises";
import { URL } from "node:url";
import type { Sql } from "../src/db.ts";

export const connectorRole = "stockroom_step06_connector";

export interface MigrationDb extends Sql {
  exec(text: string): Promise<unknown>;
}

export async function runMigrations(db: MigrationDb) {
  const directory = new URL("../db/migrations/", import.meta.url);
  const files = (await readdir(directory)).filter((file) => /^\d{4}_.+\.sql$/.test(file)).sort();
  await db.exec("BEGIN");
  try {
    await db.query("SELECT pg_advisory_xact_lock(29410)");
    await db.exec("CREATE SCHEMA IF NOT EXISTS stockroom_admin");
    await db.exec("CREATE TABLE IF NOT EXISTS stockroom_admin.migrations (name text PRIMARY KEY)");
    const applied = await db.query<{ name: string }>("SELECT name FROM stockroom_admin.migrations");
    const seen = new Set(applied.rows.map(({ name }) => name));
    for (const file of files) {
      if (seen.has(file)) continue;
      await db.exec(await readFile(new URL(file, directory), "utf8"));
      await db.query("INSERT INTO stockroom_admin.migrations (name) VALUES ($1)", [file]);
    }
    await db.query("SELECT set_config('stockroom.connector_role', $1, true)", [connectorRole]);
    await db.exec(await readFile(new URL("../db/connector.sql", import.meta.url), "utf8"));
    await db.exec("COMMIT");
  } catch (error) {
    await db.exec("ROLLBACK");
    throw error;
  }
}
