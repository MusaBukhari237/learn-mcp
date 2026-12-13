import { z } from "zod";
import { periodMessage, reportMonth, reportStatusResult, validPeriod } from "./contracts";
import { tenantEnvelopeSchema } from "./tenant";

export { reportPhase, reportSummary, type ReportSummary } from "./contracts";

export const approvalEvent = "sales-report-approved";
/** The answer to "this report covers more than a year, run it?", sent to a waiting Workflow. */
export const confirmationEvent = "sales-report-confirmed";

export const reportYear = z.number().int().min(2000).max(2100);
export const calendarYear = (year: number) => ({ from: `${year}-01`, to: `${year}-12` });

const retryNote = "Supply only to retry starting this same report after an uncertain response.";
// Step 13's tool: one calendar year, which is never more than twelve months.
export const reportInput = z.strictObject({ year: reportYear, runId: z.uuid().optional().describe(retryNote) });
// The task-capable tool: any run of whole months.
export const generateReportInput = z.strictObject({
  from: reportMonth.describe("First month of the report, such as 2025-01."),
  to: reportMonth.describe("Last month of the report, such as 2026-06. At most 60 months after from."),
  runId: z.uuid().optional().describe(retryNote),
  confirmed: z.boolean().optional().describe("Only for a client without Tasks, and only after the user has agreed to a report of more than twelve months."),
}).refine(validPeriod, periodMessage);
export type GenerateReportInput = z.infer<typeof generateReportInput>;
export const reportIdInput = z.strictObject({ runId: z.uuid() });

export const reportParams = z.strictObject({
  tenant: tenantEnvelopeSchema.strict(), from: reportMonth, to: reportMonth,
}).refine(validPeriod, periodMessage);
export type ReportParams = z.infer<typeof reportParams>;
export const reportApproval = z.strictObject({ tenant: tenantEnvelopeSchema.strict(), approvalId: z.uuid() });
export type ReportApproval = z.infer<typeof reportApproval>;
export const reportConfirmation = z.strictObject({ tenant: tenantEnvelopeSchema.strict(), confirmationId: z.uuid() });
export type ReportConfirmation = z.infer<typeof reportConfirmation>;

export const startReportOutput = z.object({ runId: z.uuid(), delivery: z.enum(["started", "uncertain", "already_started"]) });
export const reportStatusOutput = reportStatusResult;
export const approveReportOutput = z.object({ runId: z.uuid(), delivery: z.enum(["sent", "uncertain", "published"]) });
