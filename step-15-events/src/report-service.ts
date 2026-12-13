import type { ReportStatusResult } from "./contracts";
import type { CompanySql } from "./db";
import { approvalEvent, type ReportApproval, type ReportConfirmation, type ReportParams } from "./report-contracts";
import { approvalDeliveryFailure, failApprovalDelivery, prepareReport, readReportStatus, recordApproval, type FindReportPrincipal } from "./report-data";
import { toEnvelope, type TenantContext } from "./tenant";

/** The part of a Workflow binding the report code uses, so tests can pass a plain object. */
export interface ReportWorkflow {
  createBatch(instances: Array<{ id: string; params: ReportParams }>): Promise<unknown>;
  get(id: string): Promise<{
    status(): Promise<{ status: string }>;
    sendEvent(event: { type: string; payload: ReportApproval | ReportConfirmation }): Promise<void>;
    terminate(): Promise<void>;
  }>;
}

export async function approveReport(
  withCompany: CompanySql, workflow: ReportWorkflow, ctx: TenantContext, runId: string, findPrincipal: FindReportPrincipal,
) {
  const approval = await recordApproval(withCompany, runId, ctx, findPrincipal);
  if (!approval) return null;
  if (approval.phase === "published") return { delivery: "published" as const };
  if (approval.phase === "refused") {
    await workflow.get(runId).then((instance) => instance.terminate()).catch(() => undefined);
    return { delivery: "failed" as const, reason: approval.reason };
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
      return { delivery: "published" as const };
    }
    if (result.phase === "failed") {
      return { delivery: "failed" as const, reason: approvalDeliveryFailure };
    }
    return { delivery: "stopped" as const };
  }
  return { delivery: "sent" as const };
}

export interface StartedReport {
  runId: string;
  delivery: "started" | "uncertain" | "already_started";
  confirmationRequired: boolean;
  estimatedOrders: number;
}

/**
 * Records a report for the caller and starts its Workflow instance. The instance ID is the report's run ID,
 * so a retry with the same ID never starts a second run (creating in a batch skips an existing instance).
 * Returns null when the caller has no such report to retry.
 */
export async function startReport(
  withCompany: CompanySql, workflow: ReportWorkflow, ctx: TenantContext,
  input: { from: string; to: string; runId?: string | undefined }, options: { asTask: boolean },
): Promise<StartedReport | null> {
  const job = await prepareReport(withCompany, input.runId, { from: input.from, to: input.to, tenant: toEnvelope(ctx) }, options);
  if (!job) return null;
  const { runId, confirmationRequired, estimatedOrders } = job;
  if (job.alreadyStarted) return { runId, delivery: "already_started", confirmationRequired, estimatedOrders };
  try {
    await workflow.createBatch([{ id: runId, params: job.params }]);
  } catch {
    return { runId, delivery: "uncertain", confirmationRequired, estimatedOrders };
  }
  return { runId, delivery: "started", confirmationRequired, estimatedOrders };
}

/** True when the Workflow engine says the run is over without the database saying so: it errored or was terminated. */
export async function runtimeStopped(workflow: ReportWorkflow, runId: string) {
  const runtime = await workflow.get(runId).then((run) => run.status()).catch(() => null);
  return runtime?.status === "errored" || runtime?.status === "terminated";
}

/** A report's progress as the tools and the widget show it. Null when the caller has no such report. */
export async function reportStatus(
  withCompany: CompanySql, workflow: ReportWorkflow, ctx: TenantContext, runId: string, currency: string,
): Promise<ReportStatusResult | null> {
  const data = await readReportStatus(withCompany, runId, ctx);
  if (!data) return null;
  const waiting = ["queued", "awaiting_confirmation", "reading_orders", "calculating_totals", "awaiting_approval"].includes(data.phase);
  if (waiting && await runtimeStopped(workflow, runId)) {
    return { ...data, currency, phase: "failed", error: "The Workflow stopped before publishing. Start a new report." };
  }
  return { ...data, currency };
}
