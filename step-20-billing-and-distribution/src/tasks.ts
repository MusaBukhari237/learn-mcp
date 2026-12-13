import { z } from "zod";
import { monthCount, reportFinished, type ReportPhase, type ReportStatusResult } from "./contracts";
import type { CompanySql } from "./db";
import { approvalEvent, confirmationEvent, generateReportInput } from "./report-contracts";
import { cancelIfStarterGone, cancelTask, readTask, recordApproval, recordConfirmation, releaseLostApprover, type Authority, type TaskRow } from "./report-data";
import { runtimeStopped, startReport, type ReportWorkflow } from "./report-service";
import { canAdminister, type TenantContext } from "./tenant";
import { toolError } from "./tool-result";
import type { UserStateClient } from "./user-state-client";
import { rateLimitMessage } from "./write-limit";
import { reportStateText, reportText } from "./widget-text";

// The MCP Tasks extension (io.modelcontextprotocol/tasks, 2026-07-28), for one tool: generate_sales_report.
// A task is a report run. Its ID is the run ID, which is also the Cloudflare Workflow instance ID, so any
// copy of the Worker can answer for it: nothing about a task lives in memory. Everything the answers say
// is read from the report's row, which row-level security keeps inside the caller's company.

export const tasksExtension = "io.modelcontextprotocol/tasks";
export const clientCapabilitiesKey = "io.modelcontextprotocol/clientCapabilities";
export const taskTool = "generate_sales_report";
export const confirmKey = "confirm_large_report";
export const approveKey = "approve_report";

/** How long a client is told to keep a task ID. The rows are not deleted when this passes. */
export const taskTtlMs = 7 * 24 * 60 * 60 * 1000;
const workingPollMs = 5_000;
const waitingPollMs = 15_000;

/** JSON-RPC errors a task method answers with. A task that is missing and one that belongs to someone else look alike. */
export class TaskError extends Error {
  constructor(readonly code: number, message: string) { super(message); }
}
const invalidParams = -32602;
const notFound = () => new TaskError(invalidParams, "Task not found");

export interface TaskDeps {
  meter?: () => Promise<string|null>;
  ctx: TenantContext;
  withCompany: CompanySql;
  workflow: ReportWorkflow;
  /** Is this user a member of the caller's company right now? Read from the auth database, not remembered. */
  isMember(userId: string): Promise<boolean>;
  /** Who a user is in this company right now (null: not a member). Used to release an approval whose approver has left. */
  authority: Authority;
  /** The scopes of the caller's token. Starting, answering and cancelling a task need the write scope; approving needs the admin scope too. */
  scopes: readonly string[];
  /** Where a client learns how to get a token with more scopes, for the 403 challenge. */
  resourceMetadataUrl: string;
  currency(): Promise<string>;
  /** The caller's own write counter (step 11): starting a task is a write. */
  userState: Pick<UserStateClient, "take">;
}

type Json = Record<string, unknown>;

/** The extension is in the request's own capabilities. A server never returns a task to a client that did not say so. */
export function declaresTasks(params: unknown) {
  const meta = (params as { _meta?: Json } | null | undefined)?._meta;
  const capabilities = meta?.[clientCapabilitiesKey] as { extensions?: Json } | undefined;
  const entry = capabilities?.extensions?.[tasksExtension];
  return typeof entry === "object" && entry !== null && !Array.isArray(entry);
}

function statusData(row: TaskRow, currency: string): ReportStatusResult {
  return {
    runId: row.runId, from: row.from, to: row.to, currency, phase: row.phase, error: row.reason,
    approvalRecorded: row.approvalRecorded, summary: row.summary,
  };
}

const form = (message: string, property: string, title: string) => ({
  method: "elicitation/create",
  params: {
    mode: "form", message,
    requestedSchema: { type: "object", properties: { [property]: { type: "boolean", title } }, required: [property] },
  },
});

/**
 * One task, as this caller sees it. A task asks for input only from a person who can give it: the starter is asked
 * to confirm a long report, an owner or admin is asked to approve. Anyone else just sees it working, with a message.
 */
export function describeTask(row: TaskRow, ctx: TenantContext, currency: string, runtimeStopped = false): Json {
  const base = {
    taskId: row.runId, createdAt: row.createdAt, lastUpdatedAt: row.updatedAt, ttlMs: taskTtlMs,
  };
  const waiting = !(reportFinished as readonly string[]).includes(row.phase);
  const phase: ReportPhase = waiting && runtimeStopped ? "failed" : row.phase;
  const data = statusData({ ...row, phase, reason: phase === "failed" && waiting ? "The Workflow stopped before publishing. Start a new report." : row.reason }, currency);
  const message = reportStateText(data);

  if (phase === "published") {
    return {
      ...base, status: "completed", statusMessage: message,
      result: { content: [{ type: "text", text: reportText(data) }], structuredContent: data, isError: false },
    };
  }
  if (phase === "failed") {
    return { ...base, status: "failed", statusMessage: message, error: { code: -32603, message: data.error ?? "The report failed." } };
  }
  if (phase === "cancelled" || phase === "refused" || phase === "expired") {
    return { ...base, status: "cancelled", statusMessage: message };
  }
  if (phase === "awaiting_confirmation") {
    if (ctx.userId !== row.starterId) {
      return { ...base, status: "working", statusMessage: "Waiting for the person who started the report to confirm it.", pollIntervalMs: waitingPollMs };
    }
    const months = monthCount(row.from, row.to);
    return {
      ...base, status: "input_required", pollIntervalMs: waitingPollMs,
      statusMessage: `This report covers ${months} months. Confirm it to continue.`,
      inputRequests: {
        [confirmKey]: form(
          `This report covers ${months} months (${row.from} to ${row.to}) and about ${row.estimatedOrders} orders, more than a year of orders. It takes longer and reads more of your company's data. Run it?`,
          "confirm", "Run this report"),
      },
    };
  }
  if (phase === "awaiting_approval" && !row.approvalRecorded) {
    if (!canAdminister(ctx)) {
      return { ...base, status: "working", statusMessage: "The report is ready and waits for a company owner or admin to approve it.", pollIntervalMs: waitingPollMs };
    }
    return {
      ...base, status: "input_required", pollIntervalMs: waitingPollMs,
      statusMessage: "The report is ready and waits for your approval.",
      inputRequests: { [approveKey]: form(`The sales report for ${row.from} to ${row.to} is ready. Publish it to your company?`, "approve", "Publish this report") },
    };
  }
  return { ...base, status: "working", statusMessage: message, pollIntervalMs: workingPollMs };
}

const taskId = z.uuid();
async function load(deps: TaskDeps, rawId: unknown) {
  const id = taskId.safeParse(rawId);
  if (!id.success) throw notFound();
  // An approval whose approver has left is released first, so the task asks a current admin instead of waiting on a ghost.
  await releaseLostApprover(deps.withCompany, id.data, deps.authority);
  let row = await readTask(deps.withCompany, id.data, deps.ctx);
  if (!row) throw notFound();
  // Authority is checked when the task is looked at, not only when the Workflow next wakes up.
  if (!(reportFinished as readonly string[]).includes(row.phase)
    && await cancelIfStarterGone(deps.withCompany, row.runId, deps.isMember)) {
    await deps.workflow.get(row.runId).then((run) => run.terminate()).catch(() => undefined);
    row = await readTask(deps.withCompany, id.data, deps.ctx);
    if (!row) throw notFound();
  }
  return row;
}

/** tasks/get. */
export async function getTask(deps: TaskDeps, params: unknown) {
  const row = await load(deps, (params as { taskId?: unknown } | null)?.taskId);
  const waiting = !(reportFinished as readonly string[]).includes(row.phase);
  const stopped = waiting && await runtimeStopped(deps.workflow, row.runId);
  return { resultType: "complete", ...describeTask(row, deps.ctx, await deps.currency(), stopped) };
}

const answer = z.object({ action: z.enum(["accept", "decline", "cancel"]), content: z.record(z.string(), z.unknown()).optional() });
const updateParams = z.object({ taskId: z.string(), inputResponses: z.record(z.string(), z.unknown()) });

async function stop(deps: TaskDeps, runId: string, reason: string) {
  const ended = await cancelTask(deps.withCompany, runId, deps.ctx, reason);
  // The row is already cancelled, so any step still running does nothing more. Terminating ends the run itself.
  await deps.workflow.get(runId).then((run) => run.terminate()).catch(() => undefined);
  return ended;
}

/** tasks/update: the answers to the questions tasks/get listed. */
export async function updateTask(deps: TaskDeps, params: unknown) {
  const parsed = updateParams.safeParse(params);
  if (!parsed.success) throw new TaskError(invalidParams, "tasks/update needs a taskId and inputResponses.");
  const row = await load(deps, parsed.data.taskId);
  const { ctx } = deps;

  for (const [key, raw] of Object.entries(parsed.data.inputResponses)) {
    const response = answer.safeParse(raw);
    if (!response.success) throw new TaskError(invalidParams, `The response to ${key} is not an elicitation result.`);
    const accepted = response.data.action === "accept";
    const run = () => deps.workflow.get(row.runId);

    if (key === confirmKey && row.phase === "awaiting_confirmation") {
      // Only the person who started the task answers this question.
      if (ctx.userId !== row.starterId) throw new TaskError(invalidParams, "Only the person who started this task can confirm it.");
      if (!accepted || response.data.content?.confirm !== true) {
        await stop(deps, row.runId, "The person who asked for the report chose not to run it.");
        continue;
      }
      const confirmation = await recordConfirmation(deps.withCompany, row.runId, ctx);
      if (!confirmation) throw new TaskError(invalidParams, "This task is not waiting for confirmation.");
      try {
        await (await run()).sendEvent({ type: confirmationEvent, payload: confirmation.payload });
      } catch {
        // The answer is recorded, so sending the same answer again is safe.
        throw new TaskError(-32603, "The confirmation was recorded but could not be delivered. Send it again.");
      }
    } else if (key === approveKey && row.phase === "awaiting_approval") {
      if (!canAdminister(ctx)) throw new TaskError(invalidParams, "Only a company owner or admin can approve this report.");
      if (!accepted || response.data.content?.approve !== true) {
        await stop(deps, row.runId, "A company owner or admin chose not to publish the report.");
        continue;
      }
      const approval = await recordApproval(deps.withCompany, row.runId, ctx, deps.authority);
      if (!approval) throw new TaskError(invalidParams, "This account cannot approve this report.");
      if (approval.phase === "published") continue;
      try {
        const instance = await run();
        const current = await deps.authority(ctx.userId);
        if (!current || current.orgId !== ctx.orgId || !canAdminister(current)) throw new Error("Approval withdrawn");
        await instance.sendEvent({ type: approvalEvent, payload: approval.payload });
      } catch {
        throw new TaskError(-32603, "The approval was recorded but could not be delivered. Send it again.");
      }
    }
    // A key that is not outstanding (never issued, or already answered) is ignored, as the extension asks.
  }
  return { resultType: "complete" };
}

/** tasks/cancel: the starter, or an owner or admin of the same company. Cooperative: the answer is only an acknowledgement. */
export async function cancelTaskRequest(deps: TaskDeps, params: unknown) {
  const id = taskId.safeParse((params as { taskId?: unknown } | null)?.taskId);
  if (!id.success) throw notFound();
  const ended = await cancelTask(deps.withCompany, id.data, deps.ctx, "The task was cancelled by request.");
  if (!ended) throw notFound();
  await deps.workflow.get(id.data).then((run) => run.terminate()).catch(() => undefined);
  return { resultType: "complete" };
}

/**
 * tools/call generate_sales_report from a client that declared the extension: start the Workflow and answer with a
 * task handle at once. The task exists (its row is written and its Workflow is created) before the answer is sent.
 * Anything that cannot become a task is answered with an ordinary tool error.
 */
export async function createReportTask(deps: TaskDeps, argumentsValue: unknown) {
  const input = generateReportInput.safeParse(argumentsValue ?? {});
  if (!input.success) return { kind: "result" as const, result: toolError(`Invalid arguments: ${input.error.issues[0]?.message ?? "check the months."}`) };
  const verdict = await deps.userState.take();
  if (!verdict.allowed) return { kind: "result" as const, result: toolError(rateLimitMessage(verdict)) };

  const { from, to, runId } = input.data;
  let started = await startReport(deps.withCompany, deps.workflow, deps.ctx, { from, to, runId }, { asTask: true });
  // Creating a Workflow instance with an ID that exists is skipped, so asking again is safe.
  if (started?.delivery === "uncertain") started = await startReport(deps.withCompany, deps.workflow, deps.ctx, { from, to, runId: started.runId }, { asTask: true });
  if (!started) return { kind: "result" as const, result: toolError("That report is unavailable for this account and period.") };
  if (started.delivery === "uncertain") {
    await cancelTask(deps.withCompany, started.runId, deps.ctx, "The Workflow could not be started.");
    return { kind: "result" as const, result: toolError("The report could not be started. Try again.") };
  }
  const row = await readTask(deps.withCompany, started.runId, deps.ctx);
  if (!row) return { kind: "result" as const, result: toolError("The report could not be started. Try again.") };
  return {
    kind: "task" as const,
    result: {
      resultType: "task", taskId: row.runId, status: "working",
      statusMessage: started.confirmationRequired
        ? "Queued. It covers more than a year, so you will be asked to confirm it before any order is read."
        : "Queued.",
      createdAt: row.createdAt, lastUpdatedAt: row.updatedAt, ttlMs: taskTtlMs, pollIntervalMs: workingPollMs,
    },
  };
}
