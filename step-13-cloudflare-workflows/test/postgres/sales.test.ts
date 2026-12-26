import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { runMigrations } from "../../scripts/migration-runner";
import { seedDemo } from "../../scripts/demo-seed";
import { answerQuestion, compareDesigns, questions } from "../../src/sales";
import { createDatabase } from "./database";

let db: PGlite;
beforeAll(async () => { db = await createDatabase(); });
afterAll(async () => { await db?.close(); });

it("applies numbered migrations again without changing the data", async () => {
  await runMigrations(db);
  expect((await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = 'demo-harbor'")).rows).toEqual([{ n: 24 }]);
});

it("answers all ten questions for both companies without returning another company's rows", async () => {
  for (const question of questions) {
    const harbor = await answerQuestion(db, "demo-harbor", { question });
    const ridge = await answerQuestion(db, "demo-ridge", { question });
    expect(harbor.rows.length).toBeGreaterThan(0);
    expect(ridge.rows.length).toBeGreaterThan(0);
    expect(JSON.stringify(harbor)).not.toMatch(/Ridge|Boulder/);
    expect(JSON.stringify(ridge)).not.toMatch(/Harbor|Richmond|Oakland/);
    expect((await answerQuestion(db, "absent-org", { question })).rows).toEqual([]);
  }
});

it("compares actual city totals and reports inconsistencies without mixing companies", async () => {
  const harbor = await compareDesigns(db, "demo-harbor");
  expect(harbor.flat.map((row) => row.label)).toEqual(["Richmond", "Oakland"]);
  expect(harbor.normalized).toEqual([{ label: "Richmond", value: "828900" }]);
  expect(harbor.conflictingCities).toEqual([{ customerId: "harbor-customer", cities: ["Oakland", "Richmond"] }]);
  expect(harbor.bundledRows).toBe(1);
  expect((await compareDesigns(db, "demo-ridge")).conflictingCities).toEqual([]);
});

it("prevents foreign keys from pointing at another company's rows", async () => {
  await expect(db.query("INSERT INTO orders VALUES ('demo-ridge', 'probe', 'harbor-customer', '2026-01-01')"))
    .rejects.toMatchObject({ code: "23503" });
});

it("copies the demo into a named company and can be retried", async () => {
  await db.transaction((tx) => seedDemo(tx, "demo-harbor", "signed-in-company"));
  await db.transaction((tx) => seedDemo(tx, "demo-harbor", "signed-in-company"));
  expect(await compareDesigns(db, "signed-in-company")).toEqual(await compareDesigns(db, "demo-harbor"));
  // Search by meaning embeds the description, so a seeded company must have the same ones.
  const descriptions = async (org: string) => (await db.query("SELECT product_id, description FROM products WHERE org_id = $1 ORDER BY product_id", [org])).rows;
  expect(await descriptions("signed-in-company")).toEqual(await descriptions("demo-harbor"));
});
