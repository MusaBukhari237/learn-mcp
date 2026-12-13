import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { importMessageSchema, csvHeader, readImportCsv, ImportCsvError } from "../../src/import-contracts";
import { processImportBatch, recordDeadLetter } from "../../src/import-data";
import { tenantDb } from "../../src/tenant-router";
import { createWorld, people, type World } from "./world";

const valid = "harbor-customer,2026-01-15,harbor-tape,2";
const csv = (...rows: string[]) => [csvHeader, ...rows].join("\n");
let world: World;
beforeAll(async () => { world = await createWorld(); }, 60_000);
afterAll(async () => { await world?.close(); });

async function start(...rows: string[]) {
  const offset = world.importMessages.length;
  const reply = await world.call(people.harborAdmin, "bulk_import_orders", { csv: csv(...rows), idempotencyKey: crypto.randomUUID() });
  expect(reply.isError).toBe(false);
  return {
    importId: reply.data!.importId as string,
    messages: world.importMessages.slice(offset).map((body) => importMessageSchema.parse(body)),
  };
}
const company = () => tenantDb(world.env, people.harborAdmin, world.connect);
const owner = async () => people.harborAdmin;
const status = (importId: string) => world.call(people.harborAdmin, "get_import_status", { importId });

describe("bulk order imports", () => {
  it("checks size, header, quotes and record shape", () => {
    expect(readImportCsv(`\uFEFF${csvHeader}\r\n"harbor-customer",2026-01-15,"tape,""matte""",2\r\n`))
      .toEqual([["harbor-customer", "2026-01-15", 'tape,"matte"', "2"]]);
    expect(() => readImportCsv(`company,${csvHeader}\nother,${valid}`)).toThrow(ImportCsvError);
    expect(() => readImportCsv(csv('"unclosed'))).toThrow(ImportCsvError);
    expect(() => readImportCsv(csv("é".repeat(12_000)))).toThrow(/bytes/);
    expect(() => readImportCsv(csv(...Array.from({ length: 501 }, () => "a")))).toThrow(/500/);
  });

  it("batches fifty data rows and handles replay with per-row failures", async () => {
    const { importId, messages } = await start(valid, "summit-customer,2026-01-15,harbor-tape,1",
      "harbor-customer,2026-01-15,summit-lantern,1", ...Array.from({ length: 48 }, () => "bad,row"));
    expect(messages.map(({ firstRow }) => firstRow)).toEqual([1, 51]);
    expect((await status(importId)).data).toMatchObject({ totalRows: 51, status: "processing" });
    for (const message of messages) await processImportBatch(company(), message, owner);
    await processImportBatch(company(), messages[0]!, owner);
    const result = (await status(importId)).data;
    expect(result).toMatchObject({ rowsDone: 1, rowsFailed: 50, moreFailures: 40, status: "finished", finished: true });
    expect(result?.failures.slice(0, 3)).toEqual([
      { row: 2, reason: "Customer or product is unavailable in this company." },
      { row: 3, reason: "Customer or product is unavailable in this company." },
      { row: 4, reason: "Expected four columns." },
    ]);
    expect((await world.shared.query("SELECT order_id FROM import_rows WHERE import_id = $1 AND order_id IS NOT NULL", [importId])).rows).toHaveLength(1);
  });

  it.each(["removed", "demoted"] as const)("stops remaining rows when the starter is %s mid-batch", async (change) => {
    const { importId, messages } = await start(valid, valid, valid);
    let checked = 0;
    await processImportBatch(company(), messages[0]!, async () => {
      if (++checked === 1) return people.harborAdmin;
      return change === "removed" ? null : { ...people.harborAdmin, role: "member" };
    });
    expect(checked).toBe(2);
    await processImportBatch(company(), messages[0]!, owner);
    expect((await status(importId)).data).toMatchObject({ rowsDone: 1, rowsFailed: 2, status: "refused", finished: true });
    expect((await status(importId)).data?.reason).toContain(change === "removed" ? "no longer a member" : "no longer has an import role");
  });

  it("finishes dead-letter rows without overwriting orders already saved", async () => {
    const { importId, messages } = await start(valid, valid);
    let checked = 0;
    await expect(processImportBatch(company(), messages[0]!, async () => {
      if (++checked > 1) throw new Error("Auth database temporarily offline");
      return people.harborAdmin;
    })).rejects.toThrow("temporarily offline");
    await recordDeadLetter(company(), messages[0]!);
    await recordDeadLetter(company(), messages[0]!);
    expect((await status(importId)).data).toMatchObject({ rowsDone: 1, rowsFailed: 1, finished: true, failures: [{ row: 2, reason: expect.stringContaining("retries exhausted") }] });
  });

  it("cannot read, retry or consume an import under a different company or user", async () => {
    const { importId, messages } = await start(valid);
    const message = messages[0]!;
    for (const other of [people.harborMember, people.summitAdmin, people.ridgeAdmin, { ...people.harborAdmin, userId: "another-admin" }]) {
      expect((await world.call(other, "get_import_status", { importId })).isError).toBe(true);
      expect((await world.call(other, "bulk_import_orders", { importId, csv: csv(valid) })).isError).toBe(true);
      const forged = { ...message, tenant: { ...message.tenant, orgId: other.orgId, userId: other.userId } };
      const routed = tenantDb(world.env, other, world.connect);
      await processImportBatch(routed, forged, async () => other);
      await recordDeadLetter(routed, forged);
    }
    const changedRequest = { ...message, tenant: { ...message.tenant, requestId: crypto.randomUUID() } };
    await processImportBatch(company(), changedRequest, owner);
    expect((await status(importId)).data).toMatchObject({ rowsDone: 0, rowsFailed: 0 });
    expect((await world.call(people.harborAdmin, "bulk_import_orders", { importId, csv: csv(valid + "0") })).isError).toBe(true);
    const replay = await world.call(people.harborAdmin, "bulk_import_orders", { importId, csv: csv(valid) });
    expect(replay.data).toMatchObject({ importId, delivery: "queued" });
    expect(world.importMessages.at(-1)).toEqual(message);
  });

  it("recovers a lost first response with the same key and saves only one order", async () => {
    const idempotencyKey = crypto.randomUUID();
    const request = { idempotencyKey, csv: csv(valid) };
    const offset = world.importMessages.length;
    // The first result is unavailable to the caller, but its queue batch was sent.
    await world.call(people.harborAdmin, "bulk_import_orders", request);
    const retry = await world.call(people.harborAdmin, "bulk_import_orders", request);
    expect(retry.isError).toBe(false);

    const messages = world.importMessages.slice(offset);
    expect(messages).toHaveLength(2);
    expect(messages[1]).toEqual(messages[0]);
    expect(retry.data?.importId).toBe(messages[0]!.importId);
    for (const message of messages) await processImportBatch(company(), message, owner);
    expect((await status(messages[0]!.importId)).data).toMatchObject({ rowsDone: 1, totalRows: 1, finished: true });
    expect((await world.shared.query("SELECT import_id FROM imports WHERE idempotency_key = $1", [idempotencyKey])).rows)
      .toEqual([{ import_id: messages[0]!.importId }]);
    expect((await world.call(people.harborAdmin, "bulk_import_orders", { ...request, csv: csv(valid + "0") })).isError).toBe(true);
    expect(world.importMessages.slice(offset)).toHaveLength(2);
    for (const other of [people.summitAdmin, { ...people.harborAdmin, userId: "another-admin" }]) {
      const separate = await world.call(other, "bulk_import_orders", request);
      expect(separate.isError).toBe(false);
      expect(separate.data?.importId).not.toBe(retry.data?.importId);
    }
  });

  it("rejects a company or user ID in tool arguments", async () => {
    for (const field of ["orgId", "userId"]) {
      expect((await world.call(people.harborAdmin, "bulk_import_orders", { csv: csv(valid), idempotencyKey: crypto.randomUUID(), [field]: "other" })).isError).toBe(true);
      expect((await world.call(people.harborAdmin, "get_import_status", { importId: crypto.randomUUID(), [field]: "other" })).isError).toBe(true);
    }
  });
});
