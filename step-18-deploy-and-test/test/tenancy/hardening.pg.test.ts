import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { csvHeader, importMessageSchema } from "../../src/import-contracts";
import { processImportBatch } from "../../src/import-data";
import { reportParams } from "../../src/report-contracts";
import { salesReportJob } from "../../src/report-data";
import { maxStaleApprovals, reportStepNames, runSalesReport } from "../../src/report-run";
import { tenantDb } from "../../src/tenant-router";
import { createWorld, harbor, people, summit, type Person, type World } from "./world";

// Step 16: two gaps a review found in the earlier steps, closed and proved.
//   1. Repeating a whole import request (the first answer was lost) must not make a second set of orders.
//   2. An approval that never reached the Workflow must not strand a report when its approver loses authority.

let world: World;
beforeAll(async () => {
  world = await createWorld();
  await world.shared.exec(`
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on)
    SELECT 'demo-harbor', 'hardening-sale-' || number, 'harbor-customer', '2081-03-01'::date FROM generate_series(1, 12) AS number;
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents)
    SELECT org_id, order_id, 1, 'harbor-tape', 1, 750 FROM orders WHERE org_id = 'demo-harbor' AND ordered_on = '2081-03-01';
  `);
}, 60_000);
afterAll(async () => { await world?.close(); });
// Each test starts with fresh write allowances: a confirmed call is two write calls, and the limit is 20 a minute.
beforeEach(() => { world.clock.now += 3_600_000; });

const admin = people.harborAdmin;
const admin2 = people.harborAdmin2;
const starter = people.harborMember;

describe("importing the same thing twice makes one import", () => {
  const row = "harbor-customer,2026-02-10,harbor-tape,1";
  const csv = (...rows: string[]) => [csvHeader, ...rows].join("\n");
  const orders = async () => (await world.shared.query<{ n: number }>("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [harbor])).rows[0]!.n;
  const importsFor = async (key: string) => (await world.shared.query("SELECT import_id FROM imports WHERE org_id = $1 AND idempotency_key = $2", [harbor, key])).rows;
  const run = async (person: Person, args: Record<string, unknown>) => {
    const reply = await world.confirmedCall(person, "bulk_import_orders", args);
    return reply;
  };
  const drain = async (from: number) => {
    const company = tenantDb(world.env, admin, world.connect);
    for (const message of world.importMessages.slice(from).map((body) => importMessageSchema.parse(body))) await processImportBatch(company, message, async () => admin);
  };

  it("finds the original import when the same CSV arrives again, and creates the orders once", async () => {
    const start = world.importMessages.length;
    const first = await run(admin, { csv: csv(row, row, row) });
    expect(first.data).toMatchObject({ delivery: "queued", repeated: false, totalRows: 3 });
    const again = await run(admin, { csv: csv(row, row, row) }); // the first answer never arrived
    expect(again.data).toMatchObject({ importId: first.data!.importId, repeated: true });
    expect(again.text).toContain("already existed");
    expect((await world.shared.query("SELECT count(*)::int AS n FROM imports WHERE org_id = $1 AND import_id = $2", [harbor, first.data!.importId])).rows[0]).toEqual({ n: 1 });
    const before = await orders();
    await drain(start); // every queued message, from both calls
    expect(await orders()).toBe(before + 3);
    // The messages of the repeat are the very same, so the consumer's lock treats them as one import.
    expect(world.importMessages.slice(start).every((message) => message.importId === first.data!.importId)).toBe(true);
    expect(new Set(world.importMessages.slice(start).map((message) => message.tenant.requestId)).size).toBe(1);
  });

  it("answers 'finished' for an import that is over, without queueing anything", async () => {
    const start = world.importMessages.length;
    const first = await run(admin, { csv: csv(row, row) });
    await drain(start);
    const sent = world.importMessages.length;
    const again = await run(admin, { csv: csv(row, row) });
    expect(again.data).toMatchObject({ importId: first.data!.importId, delivery: "finished", repeated: true });
    expect(world.importMessages.length).toBe(sent);
  });

  it("treats the caller's idempotency key as the import's name", async () => {
    const key = "monthly-feed-2026-02";
    const first = await run(admin, { csv: csv(row, row), idempotencyKey: key });
    const again = await run(admin, { csv: csv(row, row), idempotencyKey: key });
    expect(again.data).toMatchObject({ importId: first.data!.importId, repeated: true });
    expect(await importsFor(key)).toHaveLength(1);
  });

  it("refuses a key that was used for a different CSV, and imports identical rows again only under a new key", async () => {
    const key = "feed-key-reused-wrongly";
    await run(admin, { csv: csv(row), idempotencyKey: key });
    const conflict = await run(admin, { csv: csv(row, row), idempotencyKey: key });
    expect(conflict.isError).toBe(true);
    expect(conflict.text).toContain("different CSV");
    expect(await importsFor(key)).toHaveLength(1);
    const first = await run(admin, { csv: csv(row, row, row, row), idempotencyKey: "on-purpose-a" });
    const second = await run(admin, { csv: csv(row, row, row, row), idempotencyKey: "on-purpose-b" });
    expect(second.data!.importId).not.toBe(first.data!.importId);
    expect(second.data!.repeated).toBe(false);
  });

  it("makes one import when the same request arrives four times at once", async () => {
    const key = "four-at-once-0001";
    const answers = await Promise.all(Array.from({ length: 4 }, () => run(admin, { csv: csv(row, row, row, row, row), idempotencyKey: key })));
    expect(answers.every((answer) => answer.isError === false)).toBe(true);
    expect(new Set(answers.map((answer) => answer.data!.importId)).size).toBe(1);
    expect(answers.filter((answer) => answer.data!.repeated === false)).toHaveLength(1);
    expect(await importsFor(key)).toHaveLength(1);
    expect((await world.shared.query("SELECT count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2", [harbor, answers[0]!.data!.importId])).rows[0]).toEqual({ n: 5 });
  });

  it("keeps a key to its person and its company", async () => {
    const key = "shared-key-name-1";
    const mine = await run(admin, { csv: csv(row), idempotencyKey: key });
    const colleague = await run(admin2, { csv: csv(row), idempotencyKey: key });
    expect(colleague.data!.importId).not.toBe(mine.data!.importId);
    expect(colleague.data!.repeated).toBe(false);
    const otherCompany = await run(people.summitAdmin, { csv: csv("summit-customer,2026-02-10,summit-lantern,1"), idempotencyKey: key });
    expect(otherCompany.data!.repeated).toBe(false);
    expect((await world.shared.query<{ org_id: string }>("SELECT org_id FROM imports WHERE idempotency_key = $1 ORDER BY org_id, user_id", [key])).rows.map((row) => row.org_id))
      .toEqual([harbor, harbor, summit]);
    // Nobody reads or retries somebody else's import by naming its key.
    expect((await run(admin2, { csv: csv(row), importId: mine.data!.importId })).isError).toBe(true);
  });

  it("rejects a key that is too short, too long or has odd characters, before anything is written", async () => {
    for (const bad of ["short", "x".repeat(81), "has spaces in it", "semi;colon-key", "../../etc", ""]) {
      const result = await world.confirmedCall(admin, "bulk_import_orders", { csv: csv(row), idempotencyKey: bad }).catch(() => ({ isError: true }));
      expect(result.isError, bad).toBe(true);
    }
  });
});

describe("an approval that never arrived does not strand a report", () => {
  const authority = (userId: string) => world.authority(userId);

  async function readyReport() {
    const call = await world.call(starter, "start_sales_report", { year: 2081 });
    expect(call.isError, call.text).toBe(false);
    const runId = call.data!.runId as string;
    const params = reportParams.parse(world.reportInstances.get(runId));
    const job = salesReportJob(tenantDb(world.env, starter, world.connect), runId, params, authority);
    expect(await job.begin()).toBe("go");
    expect(await job.scan()).toBe(true);
    expect(await job.save((await job.calculate())!)).toBe(true);
    return { runId, job };
  }
  const status = (person: Person, runId: string) => world.call(person, "get_report_status", { runId });
  const approvalRow = async (runId: string) => (await world.shared.query<{ approver_id: string | null; superseded: string[] }>(
    "SELECT approver_id, superseded_approval_ids::text[] AS superseded FROM reports WHERE org_id = $1 AND run_id = $2", [harbor, runId])).rows[0]!;
  const approve = async (person: Person, runId: string) => {
    const reply = await world.confirmedCall(person, "approve_report", { runId });
    return { reply, event: world.reportEvents.get(runId)! };
  };

  it("lets another admin approve once the first approver, whose approval was never delivered, has lost the role", async () => {
    const { runId, job } = await readyReport();
    const first = await approve(admin, runId);
    expect(first.reply.data).toMatchObject({ delivery: "sent" });
    // While the first approver is still an admin, nobody else may take over.
    expect((await world.confirmedCall(admin2, "approve_report", { runId })).isError).toBe(true);
    world.demoted.add(admin.userId);
    try {
      const second = await approve(admin2, runId);
      expect(second.reply.data).toMatchObject({ delivery: "sent" });
      expect(second.event.approvalId).not.toBe(first.event.approvalId);
      expect((await approvalRow(runId)).superseded).toEqual([first.event.approvalId]);
      // The old approval arrives late. It neither publishes nor cancels the current one.
      expect(await job.publish(first.event)).toBe("stale");
      expect((await status(starter, runId)).data).toMatchObject({ phase: "awaiting_approval" });
      expect(await job.publish(second.event)).toBe(true);
      expect((await status(starter, runId)).data).toMatchObject({ phase: "published" });
    } finally { world.demoted.delete(admin.userId); }
  });

  it("releases an approval whose approver has left, as soon as somebody looks, so the status never says 'approved' for a ghost", async () => {
    const { runId } = await readyReport();
    await approve(admin, runId);
    expect((await status(starter, runId)).data).toMatchObject({ approvalRecorded: true });
    world.removed.add(admin.userId);
    try {
      expect((await status(starter, runId)).data).toMatchObject({ phase: "awaiting_approval", approvalRecorded: false });
      expect((await approvalRow(runId)).approver_id).toBeNull();
      expect((await world.confirmedCall(admin2, "approve_report", { runId })).data).toMatchObject({ delivery: "sent" });
    } finally { world.removed.delete(admin.userId); }
  });

  it("refuses at once when the approval did arrive and the approver is no longer an admin", async () => {
    const { runId, job } = await readyReport();
    const { event } = await approve(admin, runId);
    world.demoted.add(admin.userId);
    try {
      expect(await job.publish(event)).toBe(false);
      expect((await status(starter, runId)).data).toMatchObject({ phase: "refused", error: "The approver is no longer a company owner or admin." });
    } finally { world.demoted.delete(admin.userId); }
  });

  it("still refuses a forged event, and an event for another company's approval", async () => {
    const { runId, job } = await readyReport();
    const { event } = await approve(admin, runId);
    const forged = { ...event, approvalId: crypto.randomUUID() };
    expect(await job.publish(forged)).toBe(false);
    expect((await status(starter, runId)).data).toMatchObject({ phase: "refused" });
    const other = await readyReport();
    const second = await approve(admin, other.runId);
    expect(await other.job.publish({ ...second.event, tenant: { ...second.event.tenant, orgId: summit } })).toBe(false);
  });

  it("keeps the Workflow waiting through a late event, and publishes on the current one", async () => {
    const { runId, job } = await readyReport();
    const first = await approve(admin, runId);
    world.demoted.add(admin.userId);
    try {
      const second = await approve(admin2, runId);
      const log: string[] = [];
      const payloads = [first.event, second.event];
      const step = {
        do: async <T>(name: string, _config: WorkflowStepConfig, work: () => Promise<T>) => { log.push(name); return work(); },
        waitForEvent: async (name: string, options: { type: string; timeout: string }) => {
          log.push(name);
          expect(options.timeout).toBe("24 hours");
          return { payload: payloads.shift() };
        },
        sleep: async (name: string) => { log.push(name); },
      } as unknown as WorkflowStep;
      // The run starts at the wait: begin, scan, calculate and save were done by the job above.
      const waiting = { ...job, begin: async () => "go" as const, scan: async () => true, calculate: async () => ({ orderCount: 0, totalMinor: "0", monthly: [], topProducts: [], topCustomers: [] }), save: async () => true };
      expect(await runSalesReport(step, async () => waiting as never)).toEqual({ result: "published" });
      expect(log).toContain(`${reportStepNames.wait} 2`);
      expect(log.filter((name) => name.startsWith(reportStepNames.publish))).toEqual([reportStepNames.publish, `${reportStepNames.publish} 2`]);
    } finally { world.demoted.delete(admin.userId); }
  });

  it("gives up, and says why, when outdated approvals keep arriving", async () => {
    const { runId, job } = await readyReport();
    const first = await approve(admin, runId);
    world.demoted.add(admin.userId);
    try {
      await approve(admin2, runId);
      const step = {
        do: async <T>(_name: string, _config: WorkflowStepConfig, work: () => Promise<T>) => work(),
        waitForEvent: async () => ({ payload: first.event }),
        sleep: async () => undefined,
      } as unknown as WorkflowStep;
      const waiting = { ...job, begin: async () => "go" as const, scan: async () => true, calculate: async () => ({ orderCount: 0, totalMinor: "0", monthly: [], topProducts: [], topCustomers: [] }), save: async () => true };
      expect(await runSalesReport(step, async () => waiting as never)).toEqual({ result: "stopped" });
      expect(maxStaleApprovals).toBe(5);
      expect((await status(starter, runId)).data).toMatchObject({ phase: "failed", error: expect.stringContaining("outdated approvals") });
    } finally { world.demoted.delete(admin.userId); }
  });

  it("shows a task whose approver has left as waiting for a current admin, not as being published", async () => {
    const created = await world.taskRpc(starter, "tools/call", { name: "generate_sales_report", arguments: { from: "2081-03", to: "2081-03" } });
    const taskId = created!.result!.taskId as string;
    const params = reportParams.parse(world.reportInstances.get(taskId));
    const job = salesReportJob(tenantDb(world.env, starter, world.connect), taskId, params, authority);
    expect(await job.begin()).toBe("go");
    expect(await job.scan()).toBe(true);
    expect(await job.save((await job.calculate())!)).toBe(true);
    const asAdmin = await world.taskRpc(admin, "tasks/get", { taskId });
    expect(asAdmin!.result).toMatchObject({ status: "input_required" });
    await world.taskRpc(admin, "tasks/update", { taskId, inputResponses: { approve_report: { action: "accept", content: { approve: true } } } });
    expect((await world.taskRpc(admin2, "tasks/get", { taskId }))!.result).toMatchObject({ status: "working" });
    world.removed.add(admin.userId);
    try {
      expect((await world.taskRpc(admin2, "tasks/get", { taskId }))!.result).toMatchObject({ status: "input_required" });
      const approved = await world.taskRpc(admin2, "tasks/update", { taskId, inputResponses: { approve_report: { action: "accept", content: { approve: true } } } });
      expect(approved!.result).toMatchObject({ resultType: "complete" });
    } finally { world.removed.delete(admin.userId); }
  });
});

describe("scopes at the task and event doors", () => {
  it("refuses a task call without the write scope, and an approval without the admin scope", async () => {
    const readOnly = ["mcp:sales"];
    const start = await world.taskRpc(starter, "tools/call", { name: "generate_sales_report", arguments: { from: "2081-03", to: "2081-03" } }, { scopes: readOnly });
    expect(start).toMatchObject({ status: 403 });
    const created = await world.taskRpc(starter, "tools/call", { name: "generate_sales_report", arguments: { from: "2081-03", to: "2081-03" } });
    const taskId = created!.result!.taskId as string;
    expect(await world.taskRpc(starter, "tasks/get", { taskId }, { scopes: readOnly })).toMatchObject({ status: 200 });
    expect(await world.taskRpc(starter, "tasks/cancel", { taskId }, { scopes: readOnly })).toMatchObject({ status: 403 });
    const approval = { taskId, inputResponses: { approve_report: { action: "accept", content: { approve: true } } } };
    expect(await world.taskRpc(admin, "tasks/update", approval, { scopes: ["mcp:sales", "mcp:sales:write"] })).toMatchObject({ status: 403 });
  });
});
