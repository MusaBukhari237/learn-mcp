import type { CompanySql, Sql } from "./db";
import { reportSummary, type ReportApproval, type ReportParams, type ReportSummary, type reportPhase } from "./report-contracts";
import { canAdminister, toEnvelope, type Principal, type TenantContext } from "./tenant";
import type { z } from "zod";

type Phase = z.infer<typeof reportPhase>;
interface ReportRow {
  phase: Phase;
  orderCount: number;
  approverId: string | null;
  approvalId: string | null;
  approvalRequestId: string | null;
}

export async function prepareReport(withCompany: CompanySql, runId: string | undefined, params: ReportParams) {
  return withCompany(async (sql, orgId) => {
    const { tenant, year } = params;
    if (runId !== undefined) {
      const { rows } = await sql.query<{ requestId: string; phase: Phase }>(`
        SELECT request_id AS "requestId", phase FROM reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND year = $4
      `, [orgId, runId, tenant.userId, year]);
      if (!rows[0]) return null;
      return { runId, params: { year, tenant: { ...tenant, requestId: rows[0].requestId } }, alreadyStarted: rows[0].phase !== "queued" };
    }
    runId = crypto.randomUUID();
    await sql.query("INSERT INTO reports (org_id, run_id, user_id, request_id, year) VALUES ($1, $2, $3, $4, $5)",
      [orgId, runId, tenant.userId, tenant.requestId, year]);
    return { runId, params, alreadyStarted: false };
  });
}

export async function readReportStatus(withCompany: CompanySql, runId: string, ctx: TenantContext) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      year: number; phase: Phase; error: string | null; summary: ReportSummary | null; approvalRecorded: boolean;
    }>(`
      SELECT year, phase, reason AS error, approval_id IS NOT NULL AS "approvalRecorded",
        CASE WHEN phase = 'published' THEN summary ELSE NULL END AS summary
      FROM reports WHERE org_id = $1 AND run_id = $2 AND (user_id = $3 OR $4::boolean)
    `, [orgId, runId, ctx.userId, canAdminister(ctx)]);
    return rows[0] ? { runId, ...rows[0] } : null;
  });
}

export type FindReportPrincipal = (userId: string) => Promise<Principal | null>;

export async function recordApproval(
  withCompany: CompanySql, runId: string, approver: TenantContext, findPrincipal: FindReportPrincipal,
) {
  if (!canAdminister(approver)) return null;
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      phase: Phase; approverId: string | null; approvalId: string | null; approvalRequestId: string | null;
    }>(`
      SELECT phase, approver_id AS "approverId", approval_id AS "approvalId", approval_request_id AS "approvalRequestId"
      FROM reports WHERE org_id = $1 AND run_id = $2 FOR UPDATE
    `, [orgId, runId]);
    const report = rows[0];
    if (!report || !["awaiting_approval", "published"].includes(report.phase)) return null;
    if (report.phase === "published") return { phase: "published" as const };
    if (report.approverId && report.approverId !== approver.userId) {
      // A Worker can stop after committing approval and before attempting to send.
      // A later admin can close that run once the recorded approver loses authority.
      const previous = await findPrincipal(report.approverId);
      if (previous?.orgId === orgId && previous.userId === report.approverId && canAdminister(previous)) return null;
      const reason = "The recorded approver no longer has authority in this company. Start a new report.";
      await sql.query("UPDATE reports SET phase = 'refused', reason = $3 WHERE org_id = $1 AND run_id = $2",
        [orgId, runId, reason]);
      return { phase: "refused" as const, reason };
    }
    const approvalId = report.approvalId ?? crypto.randomUUID();
    const requestId = report.approvalRequestId ?? approver.requestId;
    if (!report.approvalId) {
      await sql.query(`UPDATE reports SET approver_id = $3, approval_id = $4, approval_request_id = $5
        WHERE org_id = $1 AND run_id = $2`, [orgId, runId, approver.userId, approvalId, requestId]);
    }
    return { phase: "awaiting_approval" as const, payload: { approvalId, tenant: { ...toEnvelope(approver), requestId } } };
  });
}

export const approvalDeliveryFailure = "The approval event could not be delivered. Start a new report and approve it again.";

export async function failApprovalDelivery(withCompany: CompanySql, runId: string, approvalId: string) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{ phase: Phase }>(`
      UPDATE reports SET phase = 'failed', reason = $4
      WHERE org_id = $1 AND run_id = $2 AND approval_id = $3 AND phase = 'awaiting_approval'
      RETURNING phase
    `, [orgId, runId, approvalId, approvalDeliveryFailure]);
    if (rows[0]) return { phase: rows[0].phase, stopped: true };
    const current = await sql.query<{ phase: Phase }>(
      "SELECT phase FROM reports WHERE org_id = $1 AND run_id = $2", [orgId, runId],
    );
    return { phase: current.rows[0]?.phase, stopped: false };
  });
}

const pageSize = 200;
export const maxReportOrders = 50_000;
export class ReportLimitError extends Error {}
type Cursor = { day: string; id: string };

async function readPage(sql: Sql, orgId: string, year: number, cursor: Cursor | null) {
  const { rows } = await sql.query<{
    orderCount: number; cursor: Cursor | null;
    groups: Array<{ dimension: string; key: string; amount: string }>;
  }>(`
    WITH page AS MATERIALIZED (
      SELECT o.order_id, o.ordered_on, o.customer_id FROM orders o
      WHERE o.org_id = $1 AND o.ordered_on BETWEEN $2::date AND $3::date
        AND ($4::date IS NULL OR (o.ordered_on, o.order_id) > ($4::date, $5::text))
      ORDER BY o.ordered_on, o.order_id LIMIT $6
    ), sold AS (
      SELECT to_char(p.ordered_on, 'YYYY-MM') AS month_key, i.product_id, p.customer_id,
        i.quantity::numeric * i.unit_price_cents AS amount
      FROM page p JOIN order_items i ON i.org_id = $1 AND i.order_id = p.order_id
    ), grouped AS (
      SELECT CASE WHEN GROUPING(month_key) = 0 THEN 'month' WHEN GROUPING(product_id) = 0 THEN 'product' ELSE 'customer' END AS dimension,
        COALESCE(month_key, product_id, customer_id) AS key, sum(amount)::text AS amount
      FROM sold GROUP BY GROUPING SETS ((month_key), (product_id), (customer_id))
    )
    SELECT (SELECT count(*)::int FROM page) AS "orderCount",
      (SELECT jsonb_build_object('day', ordered_on::text, 'id', order_id) FROM page ORDER BY ordered_on DESC, order_id DESC LIMIT 1) AS cursor,
      COALESCE((SELECT jsonb_agg(g) FROM grouped g), '[]'::jsonb) AS groups
  `, [orgId, `${year}-01-01`, `${year}-12-31`, cursor?.day ?? null, cursor?.id ?? null, pageSize]);
  return rows[0]!;
}

export function salesReportJob(
  withCompany: CompanySql, runId: string, params: ReportParams, principal: FindReportPrincipal,
) {
  const { tenant, year } = params;
  const updatePhase = (sql: Sql, orgId: string, phase: Phase, reason: string | null = null) => sql.query(`
    UPDATE reports SET phase = $3, reason = $4 WHERE org_id = $1 AND run_id = $2`, [orgId, runId, phase, reason]);

  async function lock(sql: Sql, orgId: string): Promise<ReportRow | undefined> {
    if (orgId !== tenant.orgId) return undefined;
    const { rows } = await sql.query<ReportRow & Record<string, unknown>>(`
      SELECT phase, order_count AS "orderCount", approver_id AS "approverId", approval_id AS "approvalId",
        approval_request_id AS "approvalRequestId"
      FROM reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND request_id = $4 AND year = $5 FOR UPDATE
    `, [orgId, runId, tenant.userId, tenant.requestId, year]);
    return rows[0];
  }

  async function current(userId: string) {
    const actor = await principal(userId);
    return actor?.orgId === tenant.orgId && actor.userId === userId ? actor : null;
  }

  async function starterCanContinue(sql: Sql, orgId: string) {
    if (await current(tenant.userId)) return true;
    await updatePhase(sql, orgId, "refused", "The starter is no longer a member of this company.");
    return false;
  }

  return {
    begin: () => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase === "reading_orders") return true;
      if (job?.phase !== "queued" || !await starterCanContinue(sql, orgId)) return false;
      await updatePhase(sql, orgId, "reading_orders");
      return true;
    }),
    scan: () => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase === "calculating_totals") return true;
      if (job?.phase !== "reading_orders") return false;
      await sql.query("SAVEPOINT report_scan");
      let orderCount = 0;
      let cursor: Cursor | null = null;
      for (;;) {
        const page = await readPage(sql, orgId, year, cursor);
        orderCount += page.orderCount;
        if (orderCount > maxReportOrders) throw new ReportLimitError("This year has more than 50,000 orders. Ask an administrator for a larger export.");
        if (!await current(tenant.userId)) {
          await sql.query("ROLLBACK TO SAVEPOINT report_scan");
          await updatePhase(sql, orgId, "refused", "The starter is no longer a member of this company.");
          return false;
        }
        await sql.query(`INSERT INTO report_totals (org_id, run_id, dimension, group_key, amount)
          SELECT $1, $2, dimension, key, amount::numeric
          FROM jsonb_to_recordset($3::jsonb) AS totals(dimension text, key text, amount text)
          ON CONFLICT (org_id, run_id, dimension, group_key) DO UPDATE SET amount = report_totals.amount + excluded.amount`,
        [orgId, runId, JSON.stringify(page.groups)]);
        if (page.orderCount < pageSize) break;
        cursor = page.cursor;
      }
      if (!await current(tenant.userId)) {
        await sql.query("ROLLBACK TO SAVEPOINT report_scan");
        await updatePhase(sql, orgId, "refused", "The starter is no longer a member of this company.");
        return false;
      }
      await sql.query("UPDATE reports SET phase = 'calculating_totals', order_count = $3 WHERE org_id = $1 AND run_id = $2",
        [orgId, runId, orderCount]);
      return true;
    }, { repeatableRead: true }),
    calculate: () => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase !== "calculating_totals" || !await starterCanContinue(sql, orgId)) return null;
      const { rows } = await sql.query(`
        WITH ranked AS (
          SELECT dimension, group_key, amount, row_number() OVER (PARTITION BY dimension ORDER BY amount DESC, group_key) AS rank
          FROM report_totals WHERE org_id = $1 AND run_id = $2
        )
        SELECT $3::int AS "orderCount", COALESCE(sum(amount) FILTER (WHERE dimension = 'month'), 0)::text AS "totalMinor",
          COALESCE(jsonb_agg(jsonb_build_object('key', group_key, 'totalMinor', amount::text) ORDER BY group_key)
            FILTER (WHERE dimension = 'month'), '[]'::jsonb) AS monthly,
          COALESCE(jsonb_agg(jsonb_build_object('key', group_key, 'totalMinor', amount::text) ORDER BY rank)
            FILTER (WHERE dimension = 'product' AND rank <= 5), '[]'::jsonb) AS "topProducts",
          COALESCE(jsonb_agg(jsonb_build_object('key', group_key, 'totalMinor', amount::text) ORDER BY rank)
            FILTER (WHERE dimension = 'customer' AND rank <= 5), '[]'::jsonb) AS "topCustomers"
        FROM ranked
      `, [orgId, runId, job.orderCount]);
      return reportSummary.parse(rows[0]);
    }),
    save: (summary: ReportSummary) => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase === "awaiting_approval") return true;
      if (job?.phase !== "calculating_totals" || !await starterCanContinue(sql, orgId)) return false;
      await sql.query("UPDATE reports SET phase = 'awaiting_approval', summary = $3::jsonb WHERE org_id = $1 AND run_id = $2",
        [orgId, runId, JSON.stringify(summary)]);
      return true;
    }),
    publish: (approval: ReportApproval | undefined) => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase === "published") return true;
      if (job?.phase !== "awaiting_approval") return false;
      const matches = approval && approval.tenant.orgId === orgId && approval.tenant.userId === job.approverId
        && approval.tenant.requestId === job.approvalRequestId && approval.approvalId === job.approvalId;
      if (!matches || !job.approverId) {
        await updatePhase(sql, orgId, "refused", "The approval event did not match the recorded approval.");
        return false;
      }
      const approver = await current(job.approverId);
      if (!approver || !canAdminister(approver)) {
        await updatePhase(sql, orgId, "refused", approver
          ? "The approver is no longer a company owner or admin."
          : "The approver is no longer a member of this company.");
        return false;
      }
      if (!await starterCanContinue(sql, orgId)) return false;
      await updatePhase(sql, orgId, "published");
      return true;
    }),
    end: (phase: "failed" | "expired", reason: string) => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job && !["published", "refused", "failed", "expired"].includes(job.phase)) await updatePhase(sql, orgId, phase, reason);
    }),
  };
}
