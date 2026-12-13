import type { McpServer } from "@modelcontextprotocol/server";
import type { CompanySql } from "./db";
import { approvalEvent, approveReportOutput, reportIdInput, reportInput, reportStatusOutput, startReportOutput, type ReportApproval, type ReportParams } from "./report-contracts";
import { approvalDeliveryFailure, failApprovalDelivery, prepareReport, readReportStatus, recordApproval, type FindReportPrincipal } from "./report-data";
import { canAdminister, toEnvelope, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult } from "./tool-result";

export interface ReportWorkflow {
  createBatch(instances: Array<{ id: string; params: ReportParams }>): Promise<unknown>;
  get(id: string): Promise<{
    terminate(): Promise<void>;
    status(): Promise<{ status: string }>;
    sendEvent(event: { type: string; payload: ReportApproval }): Promise<void>;
  }>;
}

export function registerReportTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, workflow: ReportWorkflow, findPrincipal: FindReportPrincipal) {
  server.registerTool("start_sales_report", {
    description: "Start generating a calendar-year sales report for the connected company, with monthly, product and customer totals. Returns a run ID. Use get_report_status to follow progress. A company owner or admin must approve before the report is published.",
    inputSchema: reportInput,
    outputSchema: startReportOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, ({ year, runId }) => recover(async () => {
    const job = await prepareReport(withCompany, runId, { year, tenant: toEnvelope(ctx) });
    if (!job) return toolError("That report is unavailable for this account and year.");
    if (job.alreadyStarted) return toolResult({ runId: job.runId, delivery: "already_started" as const }, "This report already started. Check its status.");
    try {
      // Creating in a batch skips an existing instance with this ID, so an uncertain start can be retried safely.
      await workflow.createBatch([{ id: job.runId, params: job.params }]);
    } catch {
      return toolResult({ runId: job.runId, delivery: "uncertain" as const },
        "The Workflow could not confirm creation. Check get_report_status or retry with the same year and runId.");
    }
    return toolResult({ runId: job.runId, delivery: "started" as const }, `Report ${job.runId} started. Check it with get_report_status.`);
  }, "Could not prepare the report. Try again."));

  server.registerTool("get_report_status", {
    description: "Check the current phase or read the published summary for your sales report. Company owners and admins can also check company reports they can approve. Amounts are in the company's currency minor units.",
    inputSchema: reportIdInput,
    outputSchema: reportStatusOutput,
    annotations: read,
  }, ({ runId }) => recover(async () => {
    const data = await readReportStatus(withCompany, runId, ctx);
    if (!data) return toolError("That report is unavailable for this account.");
    if (["queued", "reading_orders", "calculating_totals", "awaiting_approval"].includes(data.phase)) {
      const runtime = await workflow.get(runId).then((run) => run.status()).catch(() => null);
      if (runtime?.status === "errored" || runtime?.status === "terminated") {
        data.phase = "failed";
        data.error = "The Workflow stopped before publishing. Start a new report.";
      }
    }
    return toolResult(data, `Report ${data.phase.replaceAll("_", " ")}.`);
  }, "Could not check the report. Try again."));

  server.registerTool("approve_report", {
    description: "Approve a waiting sales report in your company for publication. Requires a company owner or admin. Only call after the approver explicitly confirms. Check get_report_status for the outcome.",
    inputSchema: reportIdInput,
    outputSchema: approveReportOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  }, ({ runId }) => recover(async () => {
    if (!canAdminister(ctx)) return toolError("Only company owners and admins can approve reports.");
    const approval = await recordApproval(withCompany, runId, ctx, findPrincipal);
    if (!approval) return toolError("That report cannot be approved by this account. Check its status and try again if it is waiting for your approval.");
    if (approval.phase === "published") return toolResult({ runId, delivery: "published" as const }, "The report is already published.");
    if (approval.phase === "refused") {
      await workflow.get(runId).then((instance) => instance.terminate()).catch(() => undefined);
      return toolResult({ runId, delivery: "failed" as const }, approval.reason);
    }
    let instance: Awaited<ReturnType<ReportWorkflow["get"]>> | undefined;
    try {
      instance = await workflow.get(runId);
      await instance.sendEvent({ type: approvalEvent, payload: approval.payload });
    } catch {
      // A delivery error can arrive after the event was accepted. Commit the
      // terminal phase first so that a late event cannot publish this report.
      const result = await failApprovalDelivery(withCompany, runId, approval.payload.approvalId);
      if (result.stopped) await instance?.terminate().catch(() => undefined);
      if (result.phase === "published") {
        return toolResult({ runId, delivery: "published" as const }, "The report is already published.");
      }
      if (result.phase === "failed") {
        return toolResult({ runId, delivery: "failed" as const }, approvalDeliveryFailure);
      }
      return toolError("The report has already stopped. Check its status for the reason.");
    }
    return toolResult({ runId, delivery: "sent" as const }, "Approval sent. Check the status for the publication result.");
  }, "Could not approve the report. Check its status and try again."));
}
