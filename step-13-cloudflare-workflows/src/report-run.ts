import type { WorkflowStep, WorkflowStepConfig } from "cloudflare:workers";
import { approvalEvent, reportApproval } from "./report-contracts";
import { ReportLimitError, type salesReportJob } from "./report-data";

export const reportStepNames = {
  begin: "Start reading orders",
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

export async function runSalesReport(step: WorkflowStep, getJob: () => Promise<Job | null>) {
  const names = reportStepNames;
  try {
    if (!await step.do(names.begin, retry, async () => (await getJob())?.begin() ?? false)) return { result: "stopped" };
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

    let payload: unknown;
    try {
      const event = await step.waitForEvent(names.wait, { type: approvalEvent, timeout: "24 hours" });
      payload = event.payload;
    } catch {
      await step.do(names.timeout, retry, async () => {
        await (await getJob())?.end("expired", "Approval was not received within 24 hours.");
        return true;
      });
      return { result: "expired" };
    }
    const approval = reportApproval.safeParse(payload);
    await step.sleep(names.sleep, "5 seconds");
    const published = await step.do(names.publish, retry,
      async () => (await getJob())?.publish(approval.data) ?? false);
    return { result: published ? "published" : "stopped" };
  } catch (error) {
    await step.do(names.failure, retry, async () => {
      await (await getJob())?.end("failed", "The report could not finish after retries. Start a new report.");
      return true;
    });
    throw error;
  }
}
