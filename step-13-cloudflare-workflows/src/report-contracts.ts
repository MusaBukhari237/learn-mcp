import { z } from "zod";
import { tenantEnvelopeSchema } from "./tenant";

export const approvalEvent = "sales-report-approved";
export const reportYear = z.number().int().min(2000).max(2100);
export const reportInput = z.strictObject({
  year: reportYear,
  runId: z.uuid().optional().describe("Supply only to retry starting this same report after an uncertain response."),
});
export const reportIdInput = z.strictObject({ runId: z.uuid() });
export const reportParams = z.strictObject({ tenant: tenantEnvelopeSchema.strict(), year: reportYear });
export type ReportParams = z.infer<typeof reportParams>;
export const reportApproval = z.strictObject({ tenant: tenantEnvelopeSchema.strict(), approvalId: z.uuid() });
export type ReportApproval = z.infer<typeof reportApproval>;

export const reportPhase = z.enum(["queued", "reading_orders", "calculating_totals", "awaiting_approval", "published", "refused", "expired", "failed"]);
const amount = z.string().regex(/^\d{1,30}$/);
const total = z.object({ key: z.string(), totalMinor: amount });
export const reportSummary = z.object({
  orderCount: z.number().int().nonnegative(),
  totalMinor: amount,
  monthly: z.array(total).max(12),
  topProducts: z.array(total).max(5),
  topCustomers: z.array(total).max(5),
});
export type ReportSummary = z.infer<typeof reportSummary>;

export const startReportOutput = z.object({ runId: z.uuid(), delivery: z.enum(["started", "uncertain", "already_started"]) });
export const reportStatusOutput = z.object({
  runId: z.uuid(), year: reportYear, phase: reportPhase, error: z.string().nullable(),
  approvalRecorded: z.boolean(), summary: reportSummary.nullable(),
});
export const approveReportOutput = z.object({ runId: z.uuid(), delivery: z.enum(["sent", "uncertain", "published"]) });
