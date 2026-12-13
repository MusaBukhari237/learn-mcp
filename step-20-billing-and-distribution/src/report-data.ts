import { confirmAboveMonths, monthCount, reportFinished, type ReportPhase } from "./contracts";
import type { CompanySql, Sql } from "./db";
import { reportSummary, type ReportApproval, type ReportConfirmation, type ReportParams, type ReportSummary } from "./report-contracts";
import { canAdminister, toEnvelope, type Principal, type TenantContext } from "./tenant";

type Phase = ReportPhase;
interface ReportRow {
  phase: Phase;
  orderCount: number;
  approverId: string | null;
  approvalId: string | null;
  approvalRequestId: string | null;
  confirmationRequired: boolean;
  confirmationId: string | null;
  confirmationRequestId: string | null;
  supersededApprovalIds: string[];
}

/** The first and last day of a period of whole months: 2025-01 to 2026-06 is 2025-01-01 to 2026-06-30. */
export function periodDates(from: string, to: string) {
  const lastDay = new Date(Date.UTC(Number(to.slice(0, 4)), Number(to.slice(5)), 0)).getUTCDate();
  return { start: `${from}-01`, end: `${to}-${String(lastDay).padStart(2, "0")}` };
}

export async function prepareReport(
  withCompany: CompanySql, runId: string | undefined, params: ReportParams, options: { asTask?: boolean } = {},
) {
  return withCompany(async (sql, orgId) => {
    const { tenant, from, to } = params;
    const { start, end } = periodDates(from, to);
    if (runId !== undefined) {
      const { rows } = await sql.query<{ requestId: string; phase: Phase; confirmationRequired: boolean; estimatedOrders: number }>(`
        SELECT request_id AS "requestId", phase, confirmation_required AS "confirmationRequired", estimated_orders AS "estimatedOrders"
        FROM reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND period_start = $4::date AND period_end = $5::date
          AND as_task = $6
      `, [orgId, runId, tenant.userId, start, end, options.asTask === true]);
      if (!rows[0]) return null;
      return {
        runId, params: { from, to, tenant: { ...tenant, requestId: rows[0].requestId } }, alreadyStarted: rows[0].phase !== "queued",
        confirmationRequired: rows[0].confirmationRequired, estimatedOrders: rows[0].estimatedOrders,
      };
    }
    runId = crypto.randomUUID();
    // Only a task can wait for the person's answer, so only a task is asked to confirm a long report.
    const confirmationRequired = options.asTask === true && monthCount(from, to) > confirmAboveMonths;
    // How big the report will be, so the question can say so. A count, not a read of any order.
    const { rows } = await sql.query<{ orders: number }>(
      "SELECT count(*)::int AS orders FROM orders WHERE org_id = $1 AND ordered_on BETWEEN $2::date AND $3::date", [orgId, start, end]);
    const estimatedOrders = rows[0]?.orders ?? 0;
    await sql.query(`INSERT INTO reports (org_id, run_id, user_id, request_id, period_start, period_end, as_task, confirmation_required, estimated_orders)
      VALUES ($1, $2, $3, $4, $5::date, $6::date, $7, $8, $9)`,
    [orgId, runId, tenant.userId, tenant.requestId, start, end, options.asTask === true, confirmationRequired, estimatedOrders]);
    return { runId, params, alreadyStarted: false, confirmationRequired, estimatedOrders };
  });
}

export async function readReportStatus(withCompany: CompanySql, runId: string, ctx: TenantContext) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      from: string; to: string; phase: Phase; error: string | null; summary: ReportSummary | null; approvalRecorded: boolean;
    }>(`
      SELECT to_char(period_start, 'YYYY-MM') AS "from", to_char(period_end, 'YYYY-MM') AS "to", phase, reason AS error,
        approval_id IS NOT NULL AS "approvalRecorded", CASE WHEN phase = 'published' THEN summary ELSE NULL END AS summary
      FROM reports WHERE org_id = $1 AND run_id = $2 AND (user_id = $3 OR $4::boolean)
    `, [orgId, runId, ctx.userId, canAdminister(ctx)]);
    return rows[0] ? { runId, ...rows[0] } : null;
  });
}

/** Who a person is in this company right now: null when they have left. Read from the auth database each time. */
export type Authority = (userId: string) => Promise<Principal | null>;

const stillApprover = (person: Principal | null, orgId: string) => person !== null && person.orgId === orgId && canAdminister(person);

export async function recordApproval(withCompany: CompanySql, runId: string, approver: TenantContext, authority: Authority) {
  if (!canAdminister(approver)) return null;
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      phase: Phase; approverId: string | null; approvalId: string | null; approvalRequestId: string | null;
    }>(`
      SELECT phase, approver_id AS "approverId", approval_id AS "approvalId", approval_request_id AS "approvalRequestId"
      FROM reports WHERE org_id = $1 AND run_id = $2 FOR UPDATE
    `, [orgId, runId]);
    const report = rows[0];
    if (!stillApprover(await authority(approver.userId), orgId)) return null;
    if (!report || !["awaiting_approval", "published"].includes(report.phase)) return null;
    if (report.phase === "published") return { phase: "published" as const };
    if (report.approverId && report.approverId !== approver.userId) {
      // Somebody else already approved. They keep the right to retry delivery, unless they can no longer approve:
      // then this admin replaces their approval, and the replaced one is remembered so a late event for it is ignored.
      if (stillApprover(await authority(report.approverId), orgId)) return null;
      const approvalId = crypto.randomUUID();
      await sql.query(`UPDATE reports SET approver_id = $3, approval_id = $4, approval_request_id = $5,
          superseded_approval_ids = CASE WHEN $6::uuid IS NULL THEN superseded_approval_ids ELSE array_append(superseded_approval_ids, $6::uuid) END
        WHERE org_id = $1 AND run_id = $2`, [orgId, runId, approver.userId, approvalId, approver.requestId, report.approvalId]);
      return { phase: "awaiting_approval" as const, payload: { approvalId, tenant: { ...toEnvelope(approver), requestId: approver.requestId } } };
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

/**
 * Fail fast: a report whose approver has left, or been demoted, before the approval was delivered is not "approved,
 * being published". The approval is released at once, so the status says it is waiting, and any current admin can
 * approve. Called whenever somebody looks at the report. Returns true when it released one.
 */
export async function releaseLostApprover(withCompany: CompanySql, runId: string, authority: Authority) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{ approverId: string; approvalId: string }>(`
      SELECT approver_id AS "approverId", approval_id AS "approvalId" FROM reports
      WHERE org_id = $1 AND run_id = $2 AND phase = 'awaiting_approval' AND approver_id IS NOT NULL FOR UPDATE
    `, [orgId, runId]);
    const report = rows[0];
    if (!report || stillApprover(await authority(report.approverId), orgId)) return false;
    await sql.query(`UPDATE reports SET approver_id = NULL, approval_id = NULL, approval_request_id = NULL,
        superseded_approval_ids = array_append(superseded_approval_ids, $3::uuid)
      WHERE org_id = $1 AND run_id = $2`, [orgId, runId, report.approvalId]);
    return true;
  });
}

/** Everything a task answer is built from. Only a report that was started as a task has one. */
export interface TaskRow {
  runId: string;
  starterId: string;
  from: string;
  to: string;
  phase: Phase;
  reason: string | null;
  orderCount: number;
  estimatedOrders: number;
  summary: ReportSummary | null;
  approvalRecorded: boolean;
  confirmationRequired: boolean;
  confirmationRecorded: boolean;
  createdAt: string;
  updatedAt: string;
}

const isoUtc = (column: string) => `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`;

/**
 * A task by its ID, for this caller. The company comes from the verified context (and row-level
 * security), and the row is the starter's own, or any row for an owner or admin of the company. A task
 * of another company, of another member, or one that was never a task all look the same: no row.
 */
export async function readTask(withCompany: CompanySql, runId: string, ctx: TenantContext): Promise<TaskRow | null> {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<Omit<TaskRow, "runId"> & Record<string, unknown>>(`
      SELECT user_id AS "starterId", to_char(period_start, 'YYYY-MM') AS "from", to_char(period_end, 'YYYY-MM') AS "to",
        phase, reason, order_count AS "orderCount", estimated_orders AS "estimatedOrders",
        CASE WHEN phase = 'published' THEN summary ELSE NULL END AS summary,
        approval_id IS NOT NULL AS "approvalRecorded", confirmation_required AS "confirmationRequired",
        confirmation_id IS NOT NULL AS "confirmationRecorded",
        ${isoUtc("created_at")} AS "createdAt", ${isoUtc("updated_at")} AS "updatedAt"
      FROM reports WHERE org_id = $1 AND run_id = $2 AND as_task AND (user_id = $3 OR $4::boolean)
    `, [orgId, runId, ctx.userId, canAdminister(ctx)]);
    return rows[0] ? { runId, ...rows[0] } : null;
  });
}

/**
 * The starter's answer to "run this long report?". Only the person who started the task can give it, and only
 * while the task waits for it. The answer is recorded once, with the request that gave it, so the same answer
 * can be sent again after an uncertain reply and a different one cannot replace it.
 */
export async function recordConfirmation(withCompany: CompanySql, runId: string, ctx: TenantContext) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      phase: Phase; confirmationId: string | null; confirmationRequestId: string | null;
    }>(`
      SELECT phase, confirmation_id AS "confirmationId", confirmation_request_id AS "confirmationRequestId"
      FROM reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND as_task AND confirmation_required FOR UPDATE
    `, [orgId, runId, ctx.userId]);
    const report = rows[0];
    if (!report || !["awaiting_confirmation", "reading_orders"].includes(report.phase)) return null;
    const confirmationId = report.confirmationId ?? crypto.randomUUID();
    const requestId = report.confirmationRequestId ?? ctx.requestId;
    if (!report.confirmationId) {
      if (report.phase !== "awaiting_confirmation") return null;
      await sql.query(`UPDATE reports SET confirmation_id = $3, confirmation_request_id = $4 WHERE org_id = $1 AND run_id = $2`,
        [orgId, runId, confirmationId, requestId]);
    }
    return { payload: { confirmationId, tenant: { ...toEnvelope(ctx), requestId } } };
  });
}

/**
 * Ends a task that has not finished. The starter or an owner or admin of the same company may do it. The row is
 * changed first, under a lock, so a Workflow step that is already running sees "cancelled" and does nothing more,
 * and a report that is waiting for approval can no longer be published.
 */
export async function cancelTask(withCompany: CompanySql, runId: string, ctx: TenantContext, reason: string) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{ phase: Phase }>(`
      SELECT phase FROM reports WHERE org_id = $1 AND run_id = $2 AND as_task AND (user_id = $3 OR $4::boolean) FOR UPDATE
    `, [orgId, runId, ctx.userId, canAdminister(ctx)]);
    const report = rows[0];
    if (!report) return null;
    if (!(reportFinished as readonly string[]).includes(report.phase)) {
      await sql.query("UPDATE reports SET phase = 'cancelled', reason = $3 WHERE org_id = $1 AND run_id = $2", [orgId, runId, reason]);
      return { cancelled: true };
    }
    return { cancelled: false };
  });
}

/**
 * Ends a task whose starter has left the company. Called when somebody reads or answers the task, so the
 * removal is noticed on the next look instead of when the Workflow next wakes up.
 */
export async function cancelIfStarterGone(withCompany: CompanySql, runId: string, isMember: (userId: string) => Promise<boolean>) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{ phase: Phase; starterId: string }>(`
      SELECT phase, user_id AS "starterId" FROM reports WHERE org_id = $1 AND run_id = $2 AND as_task
        AND phase IN ('queued', 'awaiting_confirmation', 'reading_orders', 'calculating_totals', 'awaiting_approval') FOR UPDATE
    `, [orgId, runId]);
    const report = rows[0];
    if (!report || await isMember(report.starterId)) return false;
    await sql.query("UPDATE reports SET phase = 'cancelled', reason = $3 WHERE org_id = $1 AND run_id = $2",
      [orgId, runId, "The person who started this report is no longer a member of the company."]);
    return true;
  });
}

const pageSize = 200;
export const maxReportOrders = 50_000;
export class ReportLimitError extends Error {}
type Cursor = { day: string; id: string };

async function readPage(sql: Sql, orgId: string, period: { start: string; end: string }, cursor: Cursor | null) {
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
  `, [orgId, period.start, period.end, cursor?.day ?? null, cursor?.id ?? null, pageSize]);
  return rows[0]!;
}

export function salesReportJob(
  withCompany: CompanySql, runId: string, params: ReportParams, principal: (userId: string) => Promise<Principal | null>,
) {
  const { tenant, from, to } = params;
  const period = periodDates(from, to);
  const updatePhase = (sql: Sql, orgId: string, phase: Phase, reason: string | null = null) => sql.query(`
    UPDATE reports SET phase = $3, reason = $4 WHERE org_id = $1 AND run_id = $2`, [orgId, runId, phase, reason]);

  async function lock(sql: Sql, orgId: string): Promise<ReportRow | undefined> {
    if (orgId !== tenant.orgId) return undefined;
    const { rows } = await sql.query<ReportRow & Record<string, unknown>>(`
      SELECT phase, order_count AS "orderCount", approver_id AS "approverId", approval_id AS "approvalId",
        approval_request_id AS "approvalRequestId", confirmation_required AS "confirmationRequired",
        confirmation_id AS "confirmationId", confirmation_request_id AS "confirmationRequestId",
        superseded_approval_ids::text[] AS "supersededApprovalIds"
      FROM reports WHERE org_id = $1 AND run_id = $2 AND user_id = $3 AND request_id = $4
        AND period_start = $5::date AND period_end = $6::date FOR UPDATE
    `, [orgId, runId, tenant.userId, tenant.requestId, period.start, period.end]);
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
    // "go" reads the orders now, "confirm" waits for the person to agree to a long report first, "stopped" ends the run.
    begin: () => withCompany(async (sql, orgId): Promise<"go" | "confirm" | "stopped"> => {
      const job = await lock(sql, orgId);
      if (job?.phase === "reading_orders") return "go";
      if (job?.phase === "awaiting_confirmation") return "confirm";
      if (job?.phase !== "queued" || !await starterCanContinue(sql, orgId)) return "stopped";
      if (job.confirmationRequired && !job.confirmationId) {
        await updatePhase(sql, orgId, "awaiting_confirmation");
        return "confirm";
      }
      await updatePhase(sql, orgId, "reading_orders");
      return "go";
    }),
    // Between waits for the answer: is the person still a member, and is the run still waiting?
    checkConfirmation: () => withCompany(async (sql, orgId): Promise<"waiting" | "go" | "stopped"> => {
      const job = await lock(sql, orgId);
      if (job?.phase === "reading_orders") return "go";
      if (job?.phase !== "awaiting_confirmation") return "stopped";
      return await starterCanContinue(sql, orgId) ? "waiting" : "stopped";
    }),
    confirm: (confirmation: ReportConfirmation | undefined) => withCompany(async (sql, orgId) => {
      const job = await lock(sql, orgId);
      if (job?.phase === "reading_orders") return true;
      if (job?.phase !== "awaiting_confirmation") return false;
      const matches = confirmation && confirmation.tenant.orgId === orgId && confirmation.tenant.userId === tenant.userId
        && confirmation.tenant.requestId === job.confirmationRequestId && confirmation.confirmationId === job.confirmationId;
      if (!matches) {
        // Nothing was recorded for this answer, so the run keeps waiting for a real one.
        return false;
      }
      if (!await starterCanContinue(sql, orgId)) return false;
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
        const page = await readPage(sql, orgId, period, cursor);
        orderCount += page.orderCount;
        if (orderCount > maxReportOrders) throw new ReportLimitError("This period has more than 50,000 orders. Ask an administrator for a larger export.");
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
    // true: published. false: stopped. "stale": an event for an approval that was replaced, which changes nothing.
    publish: (approval: ReportApproval | undefined) => withCompany(async (sql, orgId): Promise<boolean | "stale"> => {
      const job = await lock(sql, orgId);
      if (job?.phase === "published") return true;
      if (job?.phase !== "awaiting_approval") return false;
      const matches = approval && approval.tenant.orgId === orgId && approval.tenant.userId === job.approverId
        && approval.tenant.requestId === job.approvalRequestId && approval.approvalId === job.approvalId;
      if (!matches && approval && approval.tenant.orgId === orgId && job.supersededApprovalIds.includes(approval.approvalId)) {
        // A late event for an approval another admin replaced. It must neither publish nor cancel the current one.
        return "stale";
      }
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
      if (job && !(reportFinished as readonly string[]).includes(job.phase)) await updatePhase(sql, orgId, phase, reason);
    }),
  };
}
