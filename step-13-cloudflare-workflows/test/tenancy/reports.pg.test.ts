import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { afterAll, beforeAll, expect, it } from "vitest";
import { approvalEvent, reportParams } from "../../src/report-contracts";
import { recordApproval, salesReportJob } from "../../src/report-data";
import { reportStepNames, runSalesReport } from "../../src/report-run";
import { tenantDb } from "../../src/tenant-router";
import { createWorld, people, type World } from "./world";

let world: World;
const year = 2080;
const starter = people.harborMember;
const admin = people.harborAdmin;
beforeAll(async () => {
  world = await createWorld();
  await world.shared.exec(`
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on)
    SELECT 'demo-harbor', 'test-sale-' || number, 'harbor-customer', '2080-02-01'::date FROM generate_series(1, 425) AS number;
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents)
    SELECT org_id, order_id, 1, 'harbor-tape', 2, 750 FROM orders WHERE org_id = 'demo-harbor' AND ordered_on = '2080-02-01';
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on) VALUES ('demo-summit', 'foreign-sale', 'summit-customer', '2080-02-01');
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents)
    VALUES ('demo-summit', 'foreign-sale', 1, 'summit-stove', 10, 900);
  `);
}, 60_000);
afterAll(async () => { await world?.close(); });

async function start() {
  const call = await world.call(starter, "start_sales_report", { year });
  expect(call.isError).toBe(false);
  const runId = call.data!.runId as string;
  const params = reportParams.parse(world.reportInstances.get(runId));
  return { runId, params };
}
const status = (runId: string) => world.call(starter, "get_report_status", { runId });

function harness(wait: () => Promise<unknown>, afterApproval?: () => void, retryScan = false) {
  const attempts: string[] = [];
  const step = {
    async do<T>(name: string, config: WorkflowStepConfig, run: () => Promise<T>) {
      attempts.push(name);
      if (retryScan && name === reportStepNames.scan) {
        // Lose the acknowledgement after the transaction committed, then retry this same step.
        expect(config.retries?.limit).toBe(3);
        await run();
        attempts.push(name);
      }
      return run();
    },
    waitForEvent: async (name: string, options: { type: string; timeout: string }) => {
      expect(name).toBe(reportStepNames.wait);
      expect(options).toEqual({ type: approvalEvent, timeout: "24 hours" });
      return { payload: await wait() };
    },
    sleep: async (name: string, duration: string) => {
      expect(name).toBe(reportStepNames.sleep);
      expect(duration).toBe("5 seconds");
      afterApproval?.();
    },
  } as unknown as WorkflowStep;
  return { step, attempts };
}

async function approve(runId: string) {
  const result = await world.call(admin, "approve_report", { runId });
  expect(result.data).toMatchObject({ runId, delivery: "sent" });
  return world.reportEvents.get(runId);
}

it("pages a consistent year of orders, retries a committed scan and publishes only approved totals", async () => {
  const { runId, params } = await start();
  expect((await status(runId)).data).toMatchObject({ phase: "queued", summary: null });
  const resumed = await world.call(starter, "start_sales_report", { runId, year });
  expect(resumed.data?.runId).toBe(runId);
  expect(world.reportInstances.get(runId)).toEqual(params);
  const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params,
    async (userId) => userId === starter.userId ? starter : admin);
  const { step, attempts } = harness(async () => {
    expect((await status(runId)).data).toMatchObject({ phase: "awaiting_approval", summary: null });
    return approve(runId);
  }, undefined, true);
  expect(await runSalesReport(step, async () => job)).toEqual({ result: "published" });
  expect(attempts.filter((name) => name === reportStepNames.scan)).toHaveLength(2);
  expect((await status(runId)).data).toMatchObject({
    phase: "published", summary: { orderCount: 425, totalMinor: "637500", monthly: [{ key: "2080-02", totalMinor: "637500" }],
      topProducts: [{ key: "harbor-tape", totalMinor: "637500" }], topCustomers: [{ key: "harbor-customer", totalMinor: "637500" }] },
  });
  expect((await world.call(admin, "approve_report", { runId })).data?.delivery).toBe("published");
});

it.each([
  ["starter removed", "The starter is no longer a member of this company."],
  ["approver removed", "The approver is no longer a member of this company."],
  ["approver demoted", "The approver is no longer a company owner or admin."],
] as const)("refuses publication when %s after approval", async (change, error) => {
  const { runId, params } = await start();
  let changed = false;
  const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params, async (userId) => {
    if (userId === starter.userId) return changed && change === "starter removed" ? null : starter;
    if (changed && change === "approver removed") return null;
    return changed && change === "approver demoted" ? { ...admin, role: "member" } : admin;
  });
  const { step } = harness(() => approve(runId), () => { changed = true; });
  expect(await runSalesReport(step, async () => job)).toEqual({ result: "stopped" });
  expect((await status(runId)).data).toMatchObject({ phase: "refused", summary: null, error });
});

it("rolls back all partial totals when starter membership is lost between pages", async () => {
  const { runId, params } = await start();
  let checks = 0;
  const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params, async () => ++checks > 2 ? null : starter);
  expect(await job.begin()).toBe(true);
  expect(await job.scan()).toBe(false);
  expect((await status(runId)).data).toMatchObject({ phase: "refused", summary: null });
  expect((await world.shared.query("SELECT * FROM report_totals WHERE run_id = $1", [runId])).rows).toEqual([]);
});

it("expires a report awaiting approval and never publishes it", async () => {
  const { runId, params } = await start();
  const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params, async () => starter);
  const { step } = harness(async () => { throw new Error("Wait timed out"); });
  expect(await runSalesReport(step, async () => job)).toEqual({ result: "expired" });
  expect((await status(runId)).data).toMatchObject({ phase: "expired", summary: null, error: expect.stringContaining("24 hours") });
});

it("does not show or approve foreign reports, accept a forged event, or act on a different envelope", async () => {
  const { runId, params } = await start();
  const others = [people.summitAdmin, people.ridgeAdmin, { ...starter, userId: "another-member" }];
  for (const other of others) {
    expect((await world.call(other, "get_report_status", { runId })).isError).toBe(true);
    expect((await world.call(other, "start_sales_report", { runId, year })).isError).toBe(true);
  }
  const routed = tenantDb(world.env, starter, world.connect);
  const forgedEnvelope = { ...params, tenant: { ...params.tenant, requestId: crypto.randomUUID() } };
  expect(await salesReportJob(routed, runId, forgedEnvelope, async () => starter).begin()).toBe(false);
  const job = salesReportJob(routed, runId, params, async () => starter);
  const { step } = harness(async () => {
    for (const other of others) expect((await world.call(other, "approve_report", { runId })).isError).toBe(true);
    expect((await world.call(starter, "approve_report", { runId })).isError).toBe(true);
    expect((await status(runId)).data?.approvalRecorded).toBe(false);
    const recorded = await approve(runId);
    expect(recorded?.tenant).toMatchObject({ orgId: admin.orgId, userId: admin.userId });
    return { ...recorded, tenant: { ...recorded?.tenant, orgId: people.summitAdmin.orgId } };
  });
  expect(await runSalesReport(step, async () => job)).toEqual({ result: "stopped" });
  expect((await status(runId)).data).toMatchObject({ phase: "refused", summary: null });
});

it("records failed approval delivery before expiry and refuses a late event after demotion", async () => {
  const { runId, params } = await start();
  let demoted = false;
  const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params, async (userId) => {
    if (userId === starter.userId) return starter;
    return demoted ? { ...admin, role: "member" } : admin;
  });
  expect(await job.begin()).toBe(true);
  expect(await job.scan()).toBe(true);
  expect(await job.save((await job.calculate())!)).toBe(true);

  world.reportDeliveryErrors.add(runId);
  const approval = await world.call(admin, "approve_report", { runId });
  expect(approval.data).toEqual({ runId, delivery: "failed" });
  expect(world.terminatedReports.has(runId)).toBe(true);
  demoted = true;
  expect(await job.publish(world.reportEvents.get(runId))).toBe(false);
  expect((await status(runId)).data).toMatchObject({
    phase: "failed", summary: null, approvalRecorded: true, error: expect.stringContaining("could not be delivered"),
  });

  const otherAdmin = { ...admin, userId: "another-company-admin" };
  expect((await world.call(otherAdmin, "approve_report", { runId })).isError).toBe(true);
});

it("closes an undelivered approval when a different admin retries after the first approver loses authority", async () => {
  const { runId, params } = await start();
  const routed = tenantDb(world.env, starter, world.connect);
  const job = salesReportJob(routed, runId, params, async (userId) => userId === starter.userId ? starter : null);
  expect(await job.begin()).toBe(true);
  expect(await job.scan()).toBe(true);
  expect(await job.save((await job.calculate())!)).toBe(true);

  // Simulate an invocation stopping immediately after its database commit.
  const saved = await recordApproval(routed, runId, { ...admin, requestId: crypto.randomUUID() }, async () => admin);
  expect(saved?.phase).toBe("awaiting_approval");
  expect(world.reportEvents.has(runId)).toBe(false);
  const otherAdmin = { ...admin, userId: "backup-admin" };
  expect((await world.call(otherAdmin, "approve_report", { runId })).isError).toBe(true);

  world.reportPrincipals.set(admin.userId, { ...admin, role: "member" });
  try {
    expect((await world.call(otherAdmin, "approve_report", { runId })).data).toEqual({ runId, delivery: "failed" });
    expect(world.terminatedReports.has(runId)).toBe(true);
    expect(await job.publish(saved?.phase === "awaiting_approval" ? saved.payload : undefined)).toBe(false);
    expect((await status(runId)).data).toMatchObject({
      phase: "refused", summary: null, error: expect.stringContaining("no longer has authority"),
    });
  } finally {
    world.reportPrincipals.delete(admin.userId);
  }
});
