import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { connectorRole } from "../../scripts/migration-runner";
import { businessTables } from "./matrix";
import { createDatabase } from "./database";

let db: PGlite;
beforeAll(async () => { db = await createDatabase(); });
afterAll(async () => { await db?.close(); });

it("creates the connector without login, inheritance, bypass or superuser rights", async () => {
  expect((await db.query(`
    SELECT rolbypassrls, rolinherit, rolsuper, rolcanlogin, rolcreatedb, rolcreaterole
    FROM pg_roles WHERE rolname = $1`, [connectorRole])).rows)
    .toEqual([{ rolbypassrls: false, rolinherit: false, rolsuper: false, rolcanlogin: false, rolcreatedb: false, rolcreaterole: false }]);
});

it("forces row-level security with USING and WITH CHECK on the company setting for every business table", async () => {
  for (const table of businessTables) {
    expect((await db.query(`
      SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass`, [table])).rows)
      .toEqual([{ relrowsecurity: true, relforcerowsecurity: true }]);
    const policies = (await db.query<{ roles: string; qual: string; with_check: string }>(`
      SELECT roles::text, qual, with_check FROM pg_policies
      WHERE (schemaname || '.' || tablename = $1 OR tablename = $1)`, [table])).rows;
    expect(policies).toHaveLength(1);
    expect(policies[0].roles).toBe("{public}");
    for (const clause of [policies[0].qual, policies[0].with_check]) {
      expect(clause).toContain("current_setting('app.tenant_id'::text, true)");
      expect(clause).toContain("org_id");
    }
  }
});

it("lets neither role truncate, and the connector never create objects or change rows it only reads", async () => {
  for (const table of businessTables) {
    expect((await db.query(`
      SELECT has_table_privilege($1, oid, 'TRUNCATE') AS connector,
        EXISTS (SELECT FROM aclexplode(relacl) WHERE grantee = relowner AND privilege_type = 'TRUNCATE') AS owner
      FROM pg_class WHERE oid = $2::regclass`, [connectorRole, table])).rows).toEqual([{ connector: false, owner: false }]);
    // The connector may change company_settings, and replace policy documents and passages. Every other table is read-only to it, or insert-only.
    const writable = ["company_settings", "company_playbooks", "policy_documents", "policy_passages", "imports", "import_rows", "reports", "report_totals"];
    const mayDelete = ["policy_documents", "policy_passages"];
    const denied = ["UPDATE", "DELETE", "REFERENCES", "TRIGGER"].filter((privilege) =>
      !(writable.includes(table) && privilege === "UPDATE") && !(mayDelete.includes(table) && privilege === "DELETE"));
    for (const privilege of denied) {
      expect((await db.query("SELECT has_table_privilege($1, $2::regclass, $3) AS allowed", [connectorRole, table, privilege])).rows)
        .toEqual([{ allowed: false }]);
    }
  }
  expect((await db.query("SELECT has_schema_privilege($1, 'public', 'CREATE') AS creates", [connectorRole])).rows)
    .toEqual([{ creates: false }]);
});

it("lets the connector append an event and mark it published, and change nothing else about it", async () => {
  const may = async (privilege: string, column?: string) => (await db.query(
    column ? "SELECT has_column_privilege($1, 'event_outbox', $3, $2) AS allowed" : "SELECT has_table_privilege($1, 'event_outbox', $2) AS allowed",
    column ? [connectorRole, privilege, column] : [connectorRole, privilege])).rows;
  expect(await may("INSERT")).toEqual([{ allowed: true }]);
  expect(await may("DELETE")).toEqual([{ allowed: false }]);
  expect(await may("UPDATE", "published_at")).toEqual([{ allowed: true }]);
  for (const column of ["data", "name", "org_id", "event_id", "user_id", "occurred_at", "dedupe_key", "seq"]) {
    expect(await may("UPDATE", column)).toEqual([{ allowed: false }]);
  }
});

it("gives the connector no SECURITY DEFINER function, plain view or materialized view to read through", async () => {
  expect((await db.query(`
    SELECT proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.prosecdef AND n.nspname IN ('public', 'staging', 'stockroom_admin')`)).rows).toEqual([]);
  expect((await db.query(`
    SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname IN ('public', 'staging', 'stockroom_admin')
      AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY (c.reloptions), false)))`)).rows)
    .toEqual([]);
  expect((await db.query("SELECT has_schema_privilege($1, 'stockroom_admin', 'USAGE') AS reads", [connectorRole])).rows)
    .toEqual([{ reads: false }]);
});
