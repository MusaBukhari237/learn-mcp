import { registerAppTool } from "@modelcontextprotocol/ext-apps/server";
import type { McpServer } from "@modelcontextprotocol/server";
import { getSettings, type SettingsCache } from "./company-settings";
import { confirmAboveMonths, monthCount, widgetUris } from "./contracts";
import type { CompanySql } from "./db";
import {
  approvalEvent, approveReportOutput, calendarYear, generateReportInput, reportIdInput, reportInput, reportStatusOutput, startReportOutput,
} from "./report-contracts";
import { recordApproval, type Authority } from "./report-data";
import { reportStatus, startReport, type ReportWorkflow } from "./report-service";
import { canAdminister, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult, widgetResult } from "./tool-result";
import { reportText } from "./widget-text";

export type { ReportWorkflow } from "./report-service";

export function registerReportTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, workflow: ReportWorkflow, cache: SettingsCache, authority: Authority) {
  const currencyOf = async () => (await getSettings(ctx, withCompany, cache)).settings.currency;

  // Step 13's tools. They keep working unchanged for a client that has no Tasks extension: one calendar year,
  // started and followed by tool calls.
  server.registerTool("start_sales_report", {
    description: "Start generating a calendar-year sales report for the connected company, with monthly, product and customer totals. Returns a run ID. Use get_report_status to follow progress. A company owner or admin must approve before the report is published. For any other period, or if the client can follow tasks, use generate_sales_report.",
    inputSchema: reportInput,
    outputSchema: startReportOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
  }, ({ year, runId }) => recover(async () => {
    const started = await startReport(withCompany, workflow, ctx, { ...calendarYear(year), runId }, { asTask: false });
    if (!started) return toolError("That report is unavailable for this account and year.");
    if (started.delivery === "already_started") return toolResult({ runId: started.runId, delivery: "already_started" as const }, "This report already started. Check its status.");
    if (started.delivery === "uncertain") {
      return toolResult({ runId: started.runId, delivery: "uncertain" as const },
        "The Workflow could not confirm creation. Check get_report_status or retry with the same year and runId.");
    }
    return toolResult({ runId: started.runId, delivery: "started" as const }, `Report ${started.runId} started. Check it with get_report_status.`);
  }, "Could not prepare the report. Try again."));

  // The task-capable tool. A client that declared the Tasks extension never reaches this handler: the Tasks
  // gateway (tasks-gateway.ts) answers its call with a task handle. Everyone else gets the fallback below.
  registerAppTool(server, "generate_sales_report", {
    title: "Sales report",
    description: `Generate a sales report for any run of whole months (up to 60), with monthly, product and customer totals. A client that supports MCP Tasks gets a task to follow and the finished report as its result. Any other client gets the run ID and follows it with get_report_status. A company owner or admin must approve the report before it is published. A report longer than ${confirmAboveMonths} months must be confirmed by the user first: ask them, and only then pass confirmed: true.`,
    inputSchema: generateReportInput,
    outputSchema: reportStatusOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: false },
    _meta: { ui: { resourceUri: widgetUris.taskStatus } },
  }, ({ from, to, runId, confirmed }) => recover(async () => {
    const months = monthCount(from, to);
    if (months > confirmAboveMonths && !confirmed && runId === undefined) {
      return toolError(`This report covers ${months} months, which is more than a year. Ask the user whether to run it. If they agree, call generate_sales_report again with the same months and confirmed: true.`);
    }
    const started = await startReport(withCompany, workflow, ctx, { from, to, runId }, { asTask: false });
    if (!started) return toolError("That report is unavailable for this account and period.");
    const data = await reportStatus(withCompany, workflow, ctx, started.runId, await currencyOf(), authority);
    if (!data) return toolError("That report is unavailable for this account.");
    const note = started.delivery === "uncertain"
      ? " The Workflow could not confirm creation: check get_report_status, or retry with the same months and runId."
      : " Follow it with get_report_status.";
    return widgetResult(data, `Report ${data.runId} ${data.phase.replaceAll("_", " ")}.`, reportText(data) + note);
  }, "Could not prepare the report. Try again."));

  registerAppTool(server, "get_report_status", {
    title: "Sales report status",
    description: "Check the current phase or read the published summary for your sales report. Company owners and admins can also check company reports they can approve. Amounts are in the company's currency minor units.",
    inputSchema: reportIdInput,
    outputSchema: reportStatusOutput,
    annotations: read,
    _meta: { ui: { resourceUri: widgetUris.taskStatus } },
  }, ({ runId }) => recover(async () => {
    const data = await reportStatus(withCompany, workflow, ctx, runId, await currencyOf(), authority);
    if (!data) return toolError("That report is unavailable for this account.");
    return widgetResult(data, `Report ${data.phase.replaceAll("_", " ")}.`, reportText(data));
  }, "Could not check the report. Try again."));

  server.registerTool("approve_report", {
    description: "Approve a waiting sales report in your company for publication. Requires a company owner or admin. Only call after the approver explicitly confirms. Check get_report_status for the outcome.",
    inputSchema: reportIdInput,
    outputSchema: approveReportOutput,
    annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false, idempotentHint: true },
  }, ({ runId }) => recover(async () => {
    if (!canAdminister(ctx)) return toolError("Only company owners and admins can approve reports.");
    const approval = await recordApproval(withCompany, runId, ctx, authority);
    if (!approval) return toolError("That report cannot be approved by this account. Check its status and try again if it is waiting for your approval.");
    if (approval.phase === "published") return toolResult({ runId, delivery: "published" as const }, "The report is already published.");
    try {
      const run = await workflow.get(runId);
      const current = await authority(ctx.userId);
      if (!current || current.orgId !== ctx.orgId || !canAdminister(current)) return toolError("Approval requires an active company admin.");
      await run.sendEvent({ type: approvalEvent, payload: approval.payload });
    } catch {
      return toolResult({ runId, delivery: "uncertain" as const },
        "Approval was recorded. Delivery is uncertain. Check the status and retry this same approval if it is still waiting.");
    }
    return toolResult({ runId, delivery: "sent" as const }, "Approval sent. Check the status for the publication result.");
  }, "Could not approve the report. Check its status and try again."));
}
