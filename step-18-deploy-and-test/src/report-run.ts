import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { approvalEvent, confirmationEvent, reportApproval, reportConfirmation } from "./report-contracts";
import { ReportLimitError, type salesReportJob } from "./report-data";

export const reportStepNames = {
  begin: "Start the report",
  confirmWait: "Wait for confirmation",
  confirmCheck: "Check the requester is still a member",
  confirm: "Record confirmation",
  confirmTimeout: "Record confirmation timeout",
  scan: "Read order pages",
  calculate: "Calculate sales totals",
  save: "Save report for review",
  wait: "Wait for approval",
  sleep: "Pause before publish",
  publish: "Publish approved report",
  timeout: "Record approval timeout",
  failure: "Record report failure",
} as const;
const retry: WorkflowStepConfig = { retries: { limit: 3, delay: "2 seconds", backoff: "exponential" }, timeout: "2 minutes" };
type Job = ReturnType<typeof salesReportJob>;

/** A long report waits for the requester for up to six hours, in one-hour slices. Between slices the requester is checked again. */
export const confirmationSlice = "1 hour";
export const confirmationSlices = 6;
/** How many outdated approval events a run tolerates before it ends. */
export const maxStaleApprovals = 5;

async function waitForConfirmation(step: WorkflowStep, getJob: () => Promise<Job | null>): Promise<"go" | "stopped" | "expired"> {
  const names = reportStepNames;
  for (let slice = 1; slice <= confirmationSlices; slice++) {
    let payload: unknown;
    try {
      payload = (await step.waitForEvent(`${names.confirmWait} ${slice}`, { type: confirmationEvent, timeout: confirmationSlice })).payload;
    } catch {
      // A slice ended without an answer. Is the requester still a member, and is the run still waiting?
      const state = await step.do(`${names.confirmCheck} ${slice}`, retry, async () => (await getJob())?.checkConfirmation() ?? "stopped");
      if (state !== "waiting") return state;
      continue;
    }
    const answer = reportConfirmation.safeParse(payload);
    // A wrong or forged answer records nothing, and the run keeps waiting for the real one.
    if (await step.do(`${names.confirm} ${slice}`, retry, async () => (await getJob())?.confirm(answer.success ? answer.data : undefined) ?? false)) return "go";
  }
  await step.do(names.confirmTimeout, retry, async () => {
    await (await getJob())?.end("expired", "Nobody confirmed this report within six hours.");
    return true;
  });
  return "expired";
}

export async function runSalesReport(step: WorkflowStep, getJob: () => Promise<Job | null>) {
  const names = reportStepNames;
  try {
    const begun = await step.do(names.begin, retry, async () => (await getJob())?.begin() ?? "stopped");
    if (begun === "stopped") return { result: "stopped" };
    if (begun === "confirm") {
      const confirmed = await waitForConfirmation(step, getJob);
      if (confirmed !== "go") return { result: confirmed };
    }
    if (!await step.do(names.scan, { ...retry, timeout: "10 minutes" }, async () => {
      const job = await getJob();
      if (!job) return false;
      try {
        return await job.scan();
      } catch (error) {
        if (!(error instanceof ReportLimitError)) throw error;
        await job.end("failed", error.message);
        return false;
      }
    })) return { result: "stopped" };

    const summary = await step.do(names.calculate, retry, async () => (await getJob())?.calculate() ?? null);
    if (!summary || !await step.do(names.save, retry, async () => (await getJob())?.save(summary) ?? false)) {
      return { result: "stopped" };
    }

    // A late event for an approval that another admin replaced is ignored, and the run keeps waiting for the current
    // one. A few are tolerated; after that something is wrong, and the run ends instead of waiting for ever.
    for (let attempt = 1; ; attempt++) {
      const suffix = attempt === 1 ? "" : ` ${attempt}`;
      let payload: unknown;
      try {
        const event = await step.waitForEvent(`${names.wait}${suffix}`, { type: approvalEvent, timeout: "24 hours" });
        payload = event.payload;
      } catch {
        await step.do(names.timeout, retry, async () => {
          await (await getJob())?.end("expired", "Approval was not received within 24 hours.");
          return true;
        });
        return { result: "expired" };
      }
      const approval = reportApproval.safeParse(payload);
      await step.sleep(`${names.sleep}${suffix}`, "5 seconds");
      const published = await step.do(`${names.publish}${suffix}`, retry,
        async () => (await getJob())?.publish(approval.data) ?? false);
      if (published === "stale") {
        if (attempt < maxStaleApprovals) continue;
        await step.do(names.failure, retry, async () => {
          await (await getJob())?.end("failed", "Too many outdated approvals arrived. Start a new report.");
          return true;
        });
        return { result: "stopped" };
      }
      return { result: published ? "published" : "stopped" };
    }
  } catch (error) {
    await step.do(names.failure, retry, async () => {
      await (await getJob())?.end("failed", "The report could not finish after retries. Start a new report.");
      return true;
    });
    throw error;
  }
}
