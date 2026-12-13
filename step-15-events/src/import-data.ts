import type { CompanySql, Sql } from "./db";
import { maxReportedFailures, parseOrderRow, rowsPerMessage, type ImportInput, type ImportMessage } from "./import-contracts";
import { createOrder, UnavailableOrderReference } from "./order-data";
import { canAdminister, type Principal, type TenantEnvelope } from "./tenant";

export async function prepareImport(
  withCompany: CompanySql, tenant: TenantEnvelope, input: Pick<ImportInput, "importId" | "idempotencyKey">,
  hash: string, records: string[][],
) {
  return withCompany(async (sql, orgId) => {
    if (input.idempotencyKey !== undefined) {
      const importId = crypto.randomUUID();
      // The unique key serializes concurrent first calls. The job and its
      // rows commit together, so a replay can pick up a complete job.
      const { rows } = await sql.query(`
        INSERT INTO imports (org_id, import_id, user_id, request_id, csv_hash, total_rows, idempotency_key)
        VALUES ($1, $2, $3, $4, $5, $6, $7)
        ON CONFLICT (org_id, user_id, idempotency_key) DO NOTHING
        RETURNING import_id
      `, [orgId, importId, tenant.userId, tenant.requestId, hash, records.length, input.idempotencyKey]);
      if (rows.length) {
        await sql.query(`INSERT INTO import_rows (org_id, import_id, row_no, fields)
          SELECT $1, $2, row_no::int, fields FROM jsonb_array_elements($3::jsonb) WITH ORDINALITY AS input(fields, row_no)`,
        [orgId, importId, JSON.stringify(records)]);
        return { importId, tenant, finished: false };
      }
    }

    const { rows } = await sql.query<{ importId: string; requestId: string; finished: boolean }>(`
      SELECT i.import_id AS "importId", i.request_id AS "requestId", NOT EXISTS (
        SELECT 1 FROM import_rows r WHERE r.org_id = $1 AND r.import_id = i.import_id AND r.fields IS NOT NULL
      ) AS finished
      FROM imports i WHERE i.org_id = $1 AND i.user_id = $2 AND i.csv_hash = $3
        AND (i.import_id = $4 OR i.idempotency_key = $5)
    `, [orgId, tenant.userId, hash, input.importId ?? null, input.idempotencyKey ?? null]);
    const job = rows[0];
    return job ? { importId: job.importId, tenant: { ...tenant, requestId: job.requestId }, finished: job.finished } : null;
  });
}

export async function importStatus(withCompany: CompanySql, importId: string, userId: string) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{
      totalRows: number; rowsDone: number; rowsFailed: number; reason: string | null;
      failures: Array<{ row: number; reason: string }>;
    }>(`
      SELECT i.total_rows AS "totalRows", i.refused_reason AS reason,
        count(r.order_id)::int AS "rowsDone", count(r.failure)::int AS "rowsFailed",
        COALESCE((SELECT jsonb_agg(f ORDER BY f.row) FROM (
          SELECT row_no AS row, failure AS reason FROM import_rows
          WHERE org_id = $1 AND import_id = $2 AND failure IS NOT NULL ORDER BY row_no LIMIT $4
        ) f), '[]'::jsonb) AS failures
      FROM imports i JOIN import_rows r ON r.org_id = i.org_id AND r.import_id = i.import_id
      WHERE i.org_id = $1 AND i.import_id = $2 AND i.user_id = $3 GROUP BY i.org_id, i.import_id
    `, [orgId, importId, userId, maxReportedFailures]);
    const row = rows[0];
    if (!row) return null;
    const finished = row.rowsDone + row.rowsFailed === row.totalRows;
    const status = row.reason ? "refused" : finished ? "finished" : "processing";
    return { importId, ...row, finished, status, moreFailures: row.rowsFailed - row.failures.length } as const;
  });
}

async function lockImport(sql: Sql, orgId: string, { importId, tenant }: ImportMessage) {
  if (tenant.orgId !== orgId) return false;
  const { rows } = await sql.query(`SELECT 1 FROM imports
    WHERE org_id = $1 AND import_id = $2 AND user_id = $3 AND request_id = $4 AND refused_reason IS NULL FOR UPDATE`,
  [orgId, importId, tenant.userId, tenant.requestId]);
  return rows.length === 1;
}

async function refuseImport(sql: Sql, orgId: string, importId: string, reason: string) {
  await sql.query("UPDATE imports SET refused_reason = $3 WHERE org_id = $1 AND import_id = $2", [orgId, importId, reason]);
  await sql.query(`UPDATE import_rows SET fields = NULL, failure = $3
    WHERE org_id = $1 AND import_id = $2 AND fields IS NOT NULL`, [orgId, importId, reason]);
}

export async function processImportBatch(
  withCompany: CompanySql, message: ImportMessage, currentPrincipal: () => Promise<Principal | null>,
) {
  const { importId, firstRow, tenant } = message;
  for (let row = firstRow; row < firstRow + rowsPerMessage; row++) {
    const more = await withCompany(async (sql, orgId) => {
      if (!await lockImport(sql, orgId, message)) return false;
      const { rows } = await sql.query<{ fields: string[] | null }>(
        "SELECT fields FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_no = $3", [orgId, importId, row]);
      if (!rows[0]) return false;
      if (rows[0].fields === null) return true;
      const parsed = parseOrderRow(rows[0].fields);
      const actor = await currentPrincipal();
      if (!actor || actor.orgId !== tenant.orgId || actor.userId !== tenant.userId || !canAdminister(actor)) {
        const reason = actor ? "The starter no longer has an import role in this company." : "The starter is no longer a member of this company.";
        await refuseImport(sql, orgId, importId, reason);
        return false;
      }

      let failure: string | null = parsed.reason ?? null;
      let orderId: string | null = null;
      if (parsed.order) {
        await sql.query("SAVEPOINT import_row");
        try {
          ({ orderId } = await createOrder(sql, orgId, parsed.order, tenant));
        } catch (error) {
          if (!(error instanceof UnavailableOrderReference)) throw error;
          await sql.query("ROLLBACK TO SAVEPOINT import_row");
          failure = "Customer or product is unavailable in this company.";
        }
      }
      await sql.query(`UPDATE import_rows SET fields = NULL, order_id = $4, failure = $5
        WHERE org_id = $1 AND import_id = $2 AND row_no = $3`, [orgId, importId, row, orderId, failure]);
      return true;
    });
    if (!more) break;
  }
}

export async function recordDeadLetter(withCompany: CompanySql, message: ImportMessage) {
  return withCompany(async (sql, orgId) => {
    if (!await lockImport(sql, orgId, message)) return;
    await sql.query(`UPDATE import_rows SET fields = NULL, failure = 'Delivery retries exhausted. Include this row in a new import.'
      WHERE org_id = $1 AND import_id = $2 AND row_no >= $3 AND row_no < $4 AND fields IS NOT NULL`,
    [orgId, message.importId, message.firstRow, message.firstRow + rowsPerMessage]);
  });
}
