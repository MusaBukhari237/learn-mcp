import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { afterEach, expect, it } from "vitest";
import { connectorRole } from "../../scripts/migration-runner";
import { migrateEverywhere, tenantDatabasesSchema } from "../../scripts/migrate-all";

const databases: PGlite[] = [];
afterEach(async () => { await Promise.all(databases.splice(0).map((db) => db.close())); });

async function fresh() {
  const db = await PGlite.create({ extensions: { vector } });
  databases.push(db);
  return db;
}

// "Opening" a URL hands back the PGlite behind it, with the close the real client has.
const opener = (map: Record<string, PGlite>) => async (url: string) => {
  const db = map[url];
  if (!db) throw new Error(`cannot connect to ${url}`);
  return { query: db.query.bind(db) as never, exec: (text: string) => db.exec(text), close: async () => {} };
};

it("runs the same migrations on the shared and every dedicated database, each seeded with its own company only", async () => {
  const shared = await fresh();
  const dedicated = await fresh();
  const list = tenantDatabasesSchema.parse({
    shared: { url: "s", demoOrgs: ["demo-harbor"] },
    "dedicated-1": { url: "d", demoOrgs: ["demo-ridge"] },
  });
  expect(await migrateEverywhere(list, opener({ s: shared, d: dedicated }))).toEqual(["shared", "dedicated-1"]);

  const ledger = async (db: PGlite) => (await db.query<{ name: string }>("SELECT name FROM stockroom_admin.migrations ORDER BY name")).rows;
  expect(await ledger(shared)).toEqual(await ledger(dedicated));
  expect((await ledger(shared)).map(({ name }) => name)).toContain("0008_search_by_meaning.sql");
  expect((await shared.query("SELECT DISTINCT org_id FROM orders")).rows).toEqual([{ org_id: "demo-harbor" }]);
  expect((await dedicated.query("SELECT DISTINCT org_id FROM orders")).rows).toEqual([{ org_id: "demo-ridge" }]);
  for (const db of [shared, dedicated]) {
    expect((await db.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = $1", [connectorRole])).rows).toEqual([{ rolbypassrls: false }]);
    expect((await db.query("SELECT relforcerowsecurity FROM pg_class WHERE oid = 'company_settings'::regclass")).rows).toEqual([{ relforcerowsecurity: true }]);
  }
});

it("can be run again without changing anything, and keeps the earlier databases migrated when a later one fails", async () => {
  const shared = await fresh();
  const list = tenantDatabasesSchema.parse({ shared: { url: "s" }, "dedicated-1": { url: "unreachable" } });
  await expect(migrateEverywhere(list, opener({ s: shared }))).rejects.toThrow("cannot connect");
  expect((await shared.query("SELECT count(*)::int AS n FROM orders")).rows[0]).toMatchObject({ n: expect.any(Number) });
  const before = (await shared.query("SELECT count(*)::int AS n FROM stockroom_admin.migrations")).rows;
  await expect(migrateEverywhere(list, opener({ s: shared }))).rejects.toThrow("cannot connect");
  expect((await shared.query("SELECT count(*)::int AS n FROM stockroom_admin.migrations")).rows).toEqual(before);
});

it("requires the list to name the shared database", () => {
  expect(tenantDatabasesSchema.safeParse({ "dedicated-1": { url: "d" } }).success).toBe(false);
  expect(tenantDatabasesSchema.safeParse({ shared: { url: "s" }, "Bad Name": { url: "d" } }).success).toBe(false);
});
