import { CreateTaskResultV2Schema, GetTaskResultV2Schema, UpdateTaskResultV2Schema } from "@modelcontextprotocol/ext-tasks/core/v2";
import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { approvalEvent, confirmationEvent, reportParams } from "../../src/report-contracts";
import { salesReportJob } from "../../src/report-data";
import { reportStepNames, runSalesReport } from "../../src/report-run";
import { approveKey, confirmKey, taskTool, tasksExtension } from "../../src/tasks";
import { tenantDb } from "../../src/tenant-router";
import { createWorld, people, type Person, type World } from "./world";

// The Tasks extension, tested through the same gateway the Worker uses, on a real Postgres in WebAssembly.
// A person who is not in this company must learn nothing about a task, and a person who has left must not be able to continue one.

let world: World;
const starter = people.harborMember;
const admin = people.harborAdmin;
const outsiders = [people.summitAdmin, people.ridgeAdmin];
const year = { from: "2080-01", to: "2080-12" };
const long = { from: "2080-01", to: "2081-06" };

beforeAll(async () => {
  world = await createWorld();
  await world.shared.exec(`
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on)
    SELECT 'demo-harbor', 'task-sale-' || number, 'harbor-customer', CASE WHEN number <= 30 THEN '2080-02-01'::date ELSE '2081-05-01'::date END
    FROM generate_series(1, 50) AS number;
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents)
    SELECT org_id, order_id, 1, 'harbor-tape', 2, 750 FROM orders WHERE org_id = 'demo-harbor' AND order_id LIKE 'task-sale-%';
    INSERT INTO orders (org_id, order_id, customer_id, ordered_on) VALUES ('demo-summit', 'foreign-task-sale', 'summit-customer', '2080-02-01');
    INSERT INTO order_items (org_id, order_id, line_no, product_id, quantity, unit_price_cents) VALUES ('demo-summit', 'foreign-task-sale', 1, 'summit-stove', 10, 900);
  `);
}, 60_000);
afterAll(async () => { await world?.close(); });

async function ask(person: Person, method: string, params: Record<string, unknown>, options?: Parameters<World["taskRpc"]>[3]) {
  const answer = await world.taskRpc(person, method, params, options);
  if (!answer) throw new Error(`${method} was not answered by the gateway`);
  return answer;
}
async function create(person: Person, args: Record<string, unknown>) {
  const answer = await ask(person, "tools/call", { name: taskTool, arguments: args });
  expect(answer.error).toBeUndefined();
  return answer.result!;
}
async function newTask(person: Person, period: { from: string; to: string }) {
  world.clock.now += 61_000; // a fresh write-limit window, so this helper never meets the limit the last tests used up
  const result = await create(person, period);
  expect(result.resultType).toBe("task");
  return result.taskId as string;
}
const get = async (person: Person, taskId: string) => (await ask(person, "tasks/get", { taskId }));
const notFound = { code: -32602, message: "Task not found" };

/** Runs the Workflow's code for a task, answering each wait the way the test says. Anything the test does not script times out. */
function harness(waits: { confirm?: () => Promise<unknown>; approve?: () => Promise<unknown> } = {}) {
  const log: string[] = [];
  const step = {
    async do<T>(name: string, _config: WorkflowStepConfig, run: () => Promise<T>) { log.push(name); return run(); },
    async waitForEvent(name: string, options: { type: string }) {
      log.push(name);
      const wait = options.type === confirmationEvent ? waits.confirm : options.type === approvalEvent ? waits.approve : undefined;
      if (!wait) throw new Error("timed out");
      return { payload: await wait() };
    },
    async sleep() {},
  } as unknown as WorkflowStep;
  return { step, log };
}

function jobFor(taskId: string, present: (userId: string) => Promise<Person | null> = async (userId) => world.removed.has(userId) ? null : userId === starter.userId ? starter : admin) {
  const params = reportParams.parse(world.reportInstances.get(taskId));
  return salesReportJob(tenantDb(world.env, starter, world.connect), taskId, params, present);
}
const rowOf = async (taskId: string) => (await world.shared.query<Record<string, any>>("SELECT * FROM reports WHERE run_id = $1", [taskId])).rows[0]!; // eslint-disable-line -- test helper

describe("starting a task", () => {
  it("advertises the extension when the server is discovered", async () => {
    const discovered = await world.rpc(starter, "server/discover");
    expect(discovered.result?.capabilities?.extensions).toHaveProperty([tasksExtension]);
  });

  it("answers a client that declared the extension with a task handle, already durable and valid on the wire", async () => {
    const result = await create(starter, year);
    const task = CreateTaskResultV2Schema.parse(result);
    expect(task).toMatchObject({ resultType: "task", status: "working", taskId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
    expect(task.ttlMs).toBe(7 * 24 * 60 * 60 * 1000);
    // The Workflow instance has the task's ID, and the first read of the task already succeeds.
    expect(world.reportInstances.get(task.taskId)).toMatchObject({ from: "2080-01", to: "2080-12", tenant: { orgId: starter.orgId, userId: starter.userId } });
    const read = GetTaskResultV2Schema.parse((await get(starter, task.taskId)).result);
    expect(read).toMatchObject({ resultType: "complete", status: "working", taskId: task.taskId });
    expect((await rowOf(task.taskId)).confirmation_required).toBe(false);
  });

  it("gives a client without the extension the plain tool and never a task", async () => {
    expect(await world.taskRpc(starter, "tools/call", { name: taskTool, arguments: year }, { declares: false })).toBeNull();
    const plain = await world.call(starter, taskTool, year);
    expect(plain.isError).toBe(false);
    expect(plain.data).toMatchObject({ from: "2080-01", to: "2080-12", phase: "queued", summary: null });
    expect(plain.data).not.toHaveProperty("taskId");
    expect((await world.call(starter, "get_report_status", { runId: plain.data!.runId })).data?.phase).toBe("queued");
    // A run that was not started as a task is not a task, even for the person who started it.
    expect((await get(starter, plain.data!.runId)).error).toEqual(notFound);
  });

  it("keeps the step 13 tools working beside it", async () => {
    const started = await world.call(starter, "start_sales_report", { year: 2080 });
    expect(started.data).toMatchObject({ delivery: "started" });
    expect((await world.call(starter, "get_report_status", { runId: started.data!.runId })).data).toMatchObject({ from: "2080-01", to: "2080-12", phase: "queued" });
  });

  it("asks a client without Tasks to confirm a report of more than a year with a second call, and does nothing until then", async () => {
    const before = world.reportInstances.size;
    const refused = await world.call(starter, taskTool, long);
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("18 months");
    expect(world.reportInstances.size).toBe(before);
    const confirmed = await world.call(starter, taskTool, { ...long, confirmed: true });
    expect(confirmed.isError).toBe(false);
    expect(confirmed.data).toMatchObject({ from: "2080-01", to: "2081-06", phase: "queued" });
  });

  it("refuses a period that is not whole months in order, and one longer than five years", async () => {
    for (const bad of [{ from: "2080-5", to: "2080-06" }, { from: "2081-01", to: "2080-12" }, { from: "2020-01", to: "2026-01" }, { from: "2080-01", to: "2080-12", extra: 1 }]) {
      const answer = await ask(starter, "tools/call", { name: taskTool, arguments: bad });
      expect(answer.result?.isError).toBe(true);
      expect(answer.result).not.toHaveProperty("taskId");
    }
  });

  it("starts the Workflow again when the first attempt is not confirmed, and gives up cleanly when the second fails too", async () => {
    world.workflowFaults.createFails = 1;
    const second = await create(starter, year);
    expect(second.resultType).toBe("task");
    world.workflowFaults.createFails = 2;
    const failed = await create(starter, { from: "2079-01", to: "2079-03" });
    expect(failed).toMatchObject({ resultType: "complete", isError: true });
    expect(failed).not.toHaveProperty("taskId");
    const { rows } = await world.shared.query<{ phase: string }>("SELECT phase FROM reports WHERE org_id = 'demo-harbor' AND period_start = '2079-01-01'");
    expect(rows.map((row) => row.phase)).toEqual(["cancelled"]);
  });

  it("counts starting a task against the user's write limit, like any write tool", async () => {
    const person: Person = { ...starter, userId: "task-limit-user" };
    for (let n = 0; n < 20; n++) expect((await create(person, { from: "2079-01", to: "2079-02" })).resultType).toBe("task");
    const limited = await create(person, { from: "2079-01", to: "2079-02" });
    expect(limited).toMatchObject({ isError: true });
    expect(JSON.stringify(limited)).toContain("Rate limit reached");
  });
});

describe("a long report waits for its starter", () => {
  it("moves to input_required with an elicitation that states the size, and only the starter is asked", async () => {
    const taskId = await newTask(starter, long);
    expect(await jobFor(taskId).begin()).toBe("confirm");
    const asked = GetTaskResultV2Schema.parse((await get(starter, taskId)).result);
    expect(asked.status).toBe("input_required");
    const request = (asked as { inputRequests: Record<string, any> }).inputRequests[confirmKey]; // eslint-disable-line -- test reads a nested shape
    expect(request.method).toBe("elicitation/create");
    expect(request.params.message).toContain("18 months (2080-01 to 2081-06)");
    expect(request.params.message).toContain("about 50 orders");
    expect(request.params.requestedSchema).toMatchObject({ required: ["confirm"], properties: { confirm: { type: "boolean" } } });
    // A company admin sees the task, and that it waits for the starter, but is not asked.
    const seen = (await get(admin, taskId)).result!;
    expect(seen).toMatchObject({ status: "working" });
    expect(seen.statusMessage).toContain("confirm");
    expect(seen).not.toHaveProperty("inputRequests");
  });

  it("runs after the starter confirms, waits for an admin's approval, then completes with the report as its result", async () => {
    const taskId = await newTask(starter, long);
    const events: string[] = [];
    const { step, log } = harness({
      confirm: async () => {
        // The starter answers the question the task asked.
        const answered = UpdateTaskResultV2Schema.parse((await ask(starter, "tasks/update", {
          taskId, inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } },
        })).result);
        expect(answered).toMatchObject({ resultType: "complete" });
        events.push("confirmed");
        return world.confirmationEvents.get(taskId);
      },
      approve: async () => {
        // Now the report waits for an owner or admin. The starter is a member: working. The admin: asked.
        expect((await get(starter, taskId)).result).toMatchObject({ status: "working" });
        const asked = (await get(admin, taskId)).result as { status: string; inputRequests: Record<string, unknown> };
        expect(asked.status).toBe("input_required");
        expect(Object.keys(asked.inputRequests)).toEqual([approveKey]);
        // The starter cannot approve it, even by guessing the key.
        expect((await ask(starter, "tasks/update", { taskId, inputResponses: { [approveKey]: { action: "accept", content: { approve: true } } } })).error?.message)
          .toContain("Only a company owner or admin");
        await ask(admin, "tasks/update", { taskId, inputResponses: { [approveKey]: { action: "accept", content: { approve: true } } } });
        events.push("approved");
        return world.reportEvents.get(taskId);
      },
    });
    expect(await runSalesReport(step, async () => jobFor(taskId))).toEqual({ result: "published" });
    expect(events).toEqual(["confirmed", "approved"]);
    expect(log.indexOf(`${reportStepNames.confirmWait} 1`)).toBeLessThan(log.indexOf(reportStepNames.scan));

    const done = GetTaskResultV2Schema.parse((await get(starter, taskId)).result) as Record<string, any>; // eslint-disable-line -- test reads a nested shape
    expect(done.status).toBe("completed");
    expect(done.result.isError).toBe(false);
    expect(done.result.structuredContent).toMatchObject({
      runId: taskId, from: "2080-01", to: "2081-06", phase: "published",
      summary: { orderCount: 50, totalMinor: "75000", monthly: [{ key: "2080-02", totalMinor: "45000" }, { key: "2081-05", totalMinor: "30000" }] },
    });
    expect(done.result.content[0].text).toContain("50 orders");
    // The same finished report through the step 13 tool, for a client without Tasks.
    expect((await world.call(starter, "get_report_status", { runId: taskId })).data).toMatchObject({ phase: "published" });
  });

  it("cancels the task, and ends the Workflow run, when the starter says no", async () => {
    const taskId = await newTask(starter, long);
    await jobFor(taskId).begin();
    await ask(starter, "tasks/update", { taskId, inputResponses: { [confirmKey]: { action: "decline" } } });
    expect((await get(starter, taskId)).result).toMatchObject({ status: "cancelled" });
    expect(world.terminated.has(taskId)).toBe(true);
    expect(world.confirmationEvents.has(taskId)).toBe(false);
    // A step that was already running finds the report cancelled and reads nothing.
    expect(await jobFor(taskId).scan()).toBe(false);
  });

  it("refuses the answer of anyone who did not start the task, in the same company or another", async () => {
    const taskId = await newTask(starter, long);
    await jobFor(taskId).begin();
    const answer = { taskId, inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } } };
    expect((await ask(admin, "tasks/update", answer)).error?.message).toContain("Only the person who started this task");
    for (const outsider of outsiders) expect((await ask(outsider, "tasks/update", answer)).error).toEqual(notFound);
    expect((await ask({ ...starter, userId: "another-member" }, "tasks/update", answer)).error).toEqual(notFound);
    expect(world.confirmationEvents.has(taskId)).toBe(false);
    expect((await rowOf(taskId)).confirmation_id).toBeNull();
  });

  it("ignores an answer that was not recorded, and a forged one, and keeps waiting", async () => {
    const taskId = await newTask(starter, long);
    const job = jobFor(taskId);
    await job.begin();
    // No recorded answer at all.
    expect(await job.confirm(undefined)).toBe(false);
    await ask(starter, "tasks/update", { taskId, inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } } });
    const real = world.confirmationEvents.get(taskId)!;
    // Another company's envelope, another user, another request, another confirmation ID.
    for (const forged of [
      { ...real, tenant: { ...real.tenant, orgId: "demo-summit" } },
      { ...real, tenant: { ...real.tenant, userId: admin.userId } },
      { ...real, tenant: { ...real.tenant, requestId: crypto.randomUUID() } },
      { ...real, confirmationId: crypto.randomUUID() },
    ]) expect(await job.confirm(forged)).toBe(false);
    expect((await rowOf(taskId)).phase).toBe("awaiting_confirmation");
    expect(await job.confirm(real)).toBe(true);
    expect((await rowOf(taskId)).phase).toBe("reading_orders");
    // Sending the real answer again changes nothing.
    expect(await job.confirm(real)).toBe(true);
  });

  it("takes the same answer again after an uncertain reply, and records only the first", async () => {
    const taskId = await newTask(starter, long);
    await jobFor(taskId).begin();
    const answer = { taskId, inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } } };
    await ask(starter, "tasks/update", answer);
    const first = world.confirmationEvents.get(taskId);
    await ask(starter, "tasks/update", answer);
    expect(world.confirmationEvents.get(taskId)).toEqual(first);
  });

  it("expires after six one-hour waits with nobody answering", async () => {
    const taskId = await newTask(starter, long);
    const { step, log } = harness();
    expect(await runSalesReport(step, async () => jobFor(taskId))).toEqual({ result: "expired" });
    expect(log.filter((name) => name.startsWith(reportStepNames.confirmWait))).toHaveLength(6);
    expect(log.filter((name) => name.startsWith(reportStepNames.confirmCheck))).toHaveLength(6);
    expect((await get(starter, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("expired") });
  });
});

describe("authority at the moment of each step", () => {
  it("cancels a task that waits for input when its starter has left, found the next time anyone reads it", async () => {
    const taskId = await newTask(starter, long);
    await jobFor(taskId).begin();
    expect((await get(starter, taskId)).result).toMatchObject({ status: "input_required" });
    world.removed.add(starter.userId);
    try {
      const seen = (await get(admin, taskId)).result!;
      expect(seen).toMatchObject({ status: "cancelled" });
      expect(seen.statusMessage).toContain("no longer a member");
      expect(world.terminated.has(taskId)).toBe(true);
      expect((await rowOf(taskId)).phase).toBe("cancelled");
      // The Workflow, if it wakes up, does nothing: the report is already over.
      expect(await jobFor(taskId).checkConfirmation()).toBe("stopped");
      expect(await jobFor(taskId).scan()).toBe(false);
      expect((await world.call(admin, "get_report_status", { runId: taskId })).data).toMatchObject({ phase: "cancelled" });
    } finally {
      world.removed.delete(starter.userId);
    }
  });

  it("stops the Workflow itself between waits when its starter has left, and refuses an answer that arrives after", async () => {
    const taskId = await newTask(starter, long);
    const { step, log } = harness({
      confirm: async () => { throw new Error("timed out"); },
    });
    // The first one-hour wait ends with no answer, and the starter is gone when the check runs.
    let slices = 0;
    const present = async (userId: string) => (userId === starter.userId && slices >= 1 ? null : starter);
    const job = jobFor(taskId, present);
    const stepWithRemoval = {
      ...step,
      waitForEvent: async (name: string, options: { type: string }) => { slices += 1; return step.waitForEvent(name, options); },
    } as unknown as WorkflowStep;
    expect(await runSalesReport(stepWithRemoval, async () => job)).toEqual({ result: "stopped" });
    expect(log).toContain(`${reportStepNames.confirmCheck} 1`);
    expect(log).not.toContain(reportStepNames.scan);
    expect((await get(admin, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("no longer a member") });
    expect((await rowOf(taskId)).phase).toBe("refused");

    // And an answer that was recorded before the removal is refused when it is finally processed.
    const second = await newTask(starter, long);
    const secondJob = jobFor(second, async (userId) => userId === starter.userId && world.removed.has(userId) ? null : starter);
    await secondJob.begin();
    await ask(starter, "tasks/update", { taskId: second, inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } } });
    world.removed.add(starter.userId);
    try {
      expect(await secondJob.confirm(world.confirmationEvents.get(second))).toBe(false);
    } finally {
      world.removed.delete(starter.userId);
    }
    expect((await rowOf(second)).phase).toBe("refused");
  });

  it("does not publish a report whose approver was demoted after approving", async () => {
    const taskId = await newTask(starter, year);
    const { step } = harness({
      approve: async () => {
        await ask(admin, "tasks/update", { taskId, inputResponses: { [approveKey]: { action: "accept", content: { approve: true } } } });
        return world.reportEvents.get(taskId);
      },
    });
    let demoted = false;
    const job = jobFor(taskId, async (userId) => userId === admin.userId && demoted ? { ...admin, role: "member" } : userId === starter.userId ? starter : admin);
    const stepWithDemotion = { ...step, sleep: async () => { demoted = true; } } as unknown as WorkflowStep;
    expect(await runSalesReport(stepWithDemotion, async () => job)).toEqual({ result: "stopped" });
    expect((await get(starter, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: expect.stringContaining("no longer a company owner or admin") });
    expect((await world.call(admin, "get_report_status", { runId: taskId })).data?.summary).toBeNull();
  });
});

describe("one company never sees another's tasks", () => {
  it("answers a foreign task ID exactly as it answers an unknown one, for every method", async () => {
    const taskId = await newTask(starter, long);
    await jobFor(taskId).begin();
    const unknown = crypto.randomUUID();
    for (const outsider of [...outsiders, { ...starter, userId: "another-member" }]) {
      for (const [method, extra] of [
        ["tasks/get", {}], ["tasks/cancel", {}],
        ["tasks/update", { inputResponses: { [confirmKey]: { action: "accept", content: { confirm: true } } } }],
      ] as const) {
        const foreign = await ask(outsider, method, { taskId, ...extra });
        const missing = await ask(outsider, method, { taskId: unknown, ...extra });
        expect(foreign.error).toEqual(notFound);
        expect(missing.error).toEqual(notFound);
        expect(foreign.result).toBeUndefined();
      }
    }
    // Nothing happened to the task.
    expect(world.terminated.has(taskId)).toBe(false);
    expect((await rowOf(taskId)).phase).toBe("awaiting_confirmation");
    expect((await get(starter, taskId)).result).toMatchObject({ status: "input_required" });
  });

  it("never lets a task ID reach a tool or a report of another company", async () => {
    const taskId = await newTask(starter, year);
    for (const outsider of outsiders) {
      expect((await world.call(outsider, "get_report_status", { runId: taskId })).isError).toBe(true);
      expect((await world.call(outsider, "approve_report", { runId: taskId })).isError).toBe(true);
      expect((await world.call(outsider, taskTool, { ...year, runId: taskId })).isError).toBe(true);
    }
  });

  it("lets a member see and cancel only their own task, and an admin any task of the company", async () => {
    const mine = await newTask(starter, year);
    const theirs = await newTask(admin, year);
    expect((await get(starter, theirs)).error).toEqual(notFound);
    expect((await ask(starter, "tasks/cancel", { taskId: theirs })).error).toEqual(notFound);
    expect((await get(admin, mine)).result).toMatchObject({ status: "working" });
    expect((await ask(admin, "tasks/cancel", { taskId: mine })).result).toMatchObject({ resultType: "complete" });
    expect((await get(starter, mine)).result).toMatchObject({ status: "cancelled" });
    expect(world.terminated.has(mine)).toBe(true);
    expect(world.terminated.has(theirs)).toBe(false);
  });

  it("gives each company its own tasks when two companies ask for the same months", async () => {
    const own = await newTask(starter, year);
    const summitTask = await newTask(people.summitAdmin, year);
    expect(summitTask).not.toBe(own);
    expect((await get(people.summitAdmin, own)).error).toEqual(notFound);
    expect((await get(starter, summitTask)).error).toEqual(notFound);
    expect(world.reportInstances.get(summitTask)).toMatchObject({ tenant: { orgId: "demo-summit" } });
  });
});

describe("cancellation", () => {
  it("terminates the Workflow run, and a cancelled report can no longer be approved or published", async () => {
    const taskId = await newTask(starter, year);
    const job = jobFor(taskId);
    expect(await job.begin()).toBe("go");
    expect(await job.scan()).toBe(true);
    const summary = await job.calculate();
    expect(await job.save(summary!)).toBe(true);
    expect((await ask(starter, "tasks/cancel", { taskId })).result).toMatchObject({ resultType: "complete" });
    expect(world.terminated.has(taskId)).toBe(true);
    expect((await get(starter, taskId)).result).toMatchObject({ status: "cancelled" });
    // An admin who approves a minute later is refused, and publication does nothing.
    expect((await world.call(admin, "approve_report", { runId: taskId })).isError).toBe(true);
    expect(await job.publish(undefined)).toBe(false);
    expect((await world.call(starter, "get_report_status", { runId: taskId })).data).toMatchObject({ phase: "cancelled", summary: null });
  });

  it("acknowledges cancelling a task that is already over, and keeps its result", async () => {
    const taskId = await newTask(starter, { from: "2079-06", to: "2079-06" });
    await jobFor(taskId).begin();
    await ask(starter, "tasks/cancel", { taskId });
    expect((await ask(starter, "tasks/cancel", { taskId })).result).toMatchObject({ resultType: "complete" });
    expect((await get(starter, taskId)).result).toMatchObject({ status: "cancelled" });
  });

  it("reports a Workflow that errored as a failed task with a reason", async () => {
    const taskId = await newTask(starter, year);
    world.terminated.add(taskId); // the engine says "terminated" without the database knowing
    const seen = (await get(starter, taskId)).result!;
    expect(seen).toMatchObject({ status: "failed", error: { code: -32603 } });
    expect(seen.error.message).toContain("Workflow stopped");
    world.terminated.delete(taskId);
  });
});

describe("the wire", () => {
  it("rejects routing headers that disagree with the body, and leaves older protocol versions to the SDK", async () => {
    const taskId = await newTask(starter, year);
    const wrongName = await ask(starter, "tasks/get", { taskId }, { headers: { "mcp-name": crypto.randomUUID() } });
    expect(wrongName).toMatchObject({ status: 400, error: { code: -32020 } });
    const wrongMethod = await ask(starter, "tasks/get", { taskId }, { headers: { "mcp-method": "tasks/cancel" } });
    expect(wrongMethod).toMatchObject({ status: 400, error: { code: -32020 } });
    expect(await world.taskRpc(starter, "tasks/get", { taskId }, { headers: { "mcp-protocol-version": "2025-11-25" } })).toBeNull();
    expect(await world.taskRpc(starter, "tools/list", {})).toBeNull();
    expect((await get(starter, "not-a-task-id")).error).toEqual(notFound);
  });
});

it("reports a terminal task failure when approval delivery loses its acknowledgement", async () => {
  const taskId = await newTask(starter, year);
  const job = jobFor(taskId);
  expect(await job.begin()).toBe("go");
  expect(await job.scan()).toBe(true);
  expect(await job.save((await job.calculate())!)).toBe(true);

  world.reportDeliveryErrors.add(taskId);
  const updated = await ask(admin, "tasks/update", {
    taskId, inputResponses: { [approveKey]: { action: "accept", content: { approve: true } } },
  });
  expect(UpdateTaskResultV2Schema.parse(updated.result).resultType).toBe("complete");
  expect((await get(starter, taskId)).result).toMatchObject({
    status: "failed", error: { message: expect.stringContaining("could not be delivered") },
  });
  expect(world.terminated.has(taskId)).toBe(true);
  expect(world.reportEvents.has(taskId)).toBe(true);
  expect(await job.publish(world.reportEvents.get(taskId))).toBe(false);
  expect((await rowOf(taskId)).phase).toBe("failed");
});
