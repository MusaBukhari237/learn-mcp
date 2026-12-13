import { updateSettings } from "../../src/company-settings";
import type { CompanySql } from "../../src/db";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { createWorld, people, ridge, type World } from "./world";

let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });
beforeEach(async () => {
  world.cache.entries.clear();
  await world.shared.exec("DELETE FROM company_settings");
  await world.dedicated.exec("DELETE FROM company_settings");
});

it("returns defaults for a new company, then serves the next read from the cache under the company's key", async () => {
  const first = await world.call(people.harborAdmin, "get_company_settings");
  expect(first.data).toEqual({ settings: { currency: "USD", fiscalYearStartMonth: 1, salesThresholdCents: 100000 }, source: "default" });
  expect([...world.cache.entries.keys()]).toEqual(["org:demo-harbor:settings"]);
  expect((await world.call(people.harborAdmin, "get_company_settings")).data?.source).toBe("cache");
});

it("lets an admin change settings, clears the cache and reads the new value from the database", async () => {
  await world.call(people.harborMember, "get_company_settings");
  expect(world.cache.entries.size).toBe(1);
  const updated = await world.call(people.harborAdmin, "update_company_settings", { currency: "PKR", fiscalYearStartMonth: 7 });
  expect(updated.isError).toBe(false);
  expect(world.cache.entries.size).toBe(0);
  const read = await world.call(people.harborMember, "get_company_settings");
  expect(read.data).toEqual({ settings: { currency: "PKR", fiscalYearStartMonth: 7, salesThresholdCents: 100000 }, source: "database" });
  const row = await world.shared.query("SELECT updated_by FROM company_settings WHERE org_id = 'demo-harbor'");
  expect(row.rows).toEqual([{ updated_by: people.harborAdmin.userId }]);
});

it("keeps unchanged settings when only one is sent", async () => {
  await world.call(people.harborAdmin, "update_company_settings", { currency: "EUR" });
  await world.call(people.harborAdmin, "update_company_settings", { salesThresholdCents: 5000 });
  expect((await world.call(people.harborAdmin, "get_company_settings")).data?.settings)
    .toEqual({ currency: "EUR", fiscalYearStartMonth: 1, salesThresholdCents: 5000 });
});

it("refuses a regular member with a 403-style error and changes nothing", async () => {
  const result = await world.call(people.harborMember, "update_company_settings", { currency: "EUR" });
  expect(result.isError).toBe(true);
  expect(result.text).toContain("403 Forbidden");
  expect((await world.shared.query("SELECT count(*)::int AS n FROM company_settings")).rows).toEqual([{ n: 0 }]);
});

it("validates the settings before touching the database", async () => {
  for (const bad of [{}, { currency: "usd" }, { currency: "EURO" }, { fiscalYearStartMonth: 13 }, { fiscalYearStartMonth: 0 },
    { salesThresholdCents: -1 }, { salesThresholdCents: 1.5 }, { salesThresholdCents: 1e12 }]) {
    expect((await world.call(people.harborAdmin, "update_company_settings", bad)).isError, JSON.stringify(bad)).toBe(true);
  }
  expect((await world.shared.query("SELECT count(*)::int AS n FROM company_settings")).rows).toEqual([{ n: 0 }]);
});

it("treats a damaged cache entry as a miss", async () => {
  world.cache.entries.set("org:demo-harbor:settings", "{not json");
  expect((await world.call(people.harborAdmin, "get_company_settings")).data?.source).toBe("default");
  world.cache.entries.set("org:demo-harbor:settings", JSON.stringify({ currency: "ZZZZ" }));
  expect((await world.call(people.harborAdmin, "get_company_settings")).data?.source).toBe("default");
});

it("keeps an enterprise company's settings in its own database and its own cache key", async () => {
  await world.call(people.ridgeAdmin, "update_company_settings", { currency: "GBP" });
  expect((await world.dedicated.query("SELECT org_id, currency FROM company_settings")).rows).toEqual([{ org_id: ridge, currency: "GBP" }]);
  expect((await world.shared.query("SELECT 1 FROM company_settings")).rows).toEqual([]);
  await world.call(people.ridgeAdmin, "get_company_settings");
  expect([...world.cache.entries.keys()]).toEqual(["org:demo-ridge:settings"]);
});

it("preserves both patches when settings updates overlap", async () => {
  const ctx = { ...people.harborAdmin, requestId: crypto.randomUUID() };
  await world.shared.transaction(async (sql) => {
    const withCompany: CompanySql = (fn) => fn(sql, ctx.orgId);
    await Promise.all([
      updateSettings(ctx, withCompany, world.cache, { currency: "CAD" }),
      updateSettings(ctx, withCompany, world.cache, { salesThresholdCents: 0 }),
    ]);
  });
  expect((await world.call(people.harborAdmin, "get_company_settings")).data?.settings)
    .toEqual({ currency: "CAD", fiscalYearStartMonth: 1, salesThresholdCents: 0 });
});
