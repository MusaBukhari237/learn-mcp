import type { McpServer } from "@modelcontextprotocol/server";
import type { CompanySql } from "./db";
import { ImportCsvError, importIdInput, importInput, importStatusResult, readImportCsv, rowsPerMessage, startImportResult, type ImportMessage } from "./import-contracts";
import { importStatus, prepareImport } from "./import-data";
import { canAdminister, toEnvelope, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult } from "./tool-result";

export interface ImportProducer {
  sendBatch(batch: Iterable<{ body: ImportMessage; contentType: "json" }>): Promise<unknown>;
}

export function registerImportTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, queue: ImportProducer) {
  server.registerTool("bulk_import_orders", {
    description: "Queue a small CSV of confirmed orders for your company (owner or admin only). Each data row becomes a separate order with one product. Use get_import_status with the returned ID. Choose an idempotencyKey UUID before the first confirmed import and keep it. Retry a lost or uncertain result with the same key and identical CSV.",
    inputSchema: importInput,
    outputSchema: startImportResult,
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => recover(async () => {
    if (!canAdminister(ctx)) return toolError("Only company owners and admins can import orders.");
    let records: string[][];
    try {
      records = readImportCsv(input.csv);
    } catch (error) {
      if (error instanceof ImportCsvError) return toolError(error.message);
      throw error;
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input.csv));
    const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
    const job = await prepareImport(withCompany, toEnvelope(ctx), input, hash, records);
    if (!job) return toolError("That import is unavailable for this account and CSV. Check the original idempotency key or import ID and use the identical CSV.");
    const { importId, tenant } = job;
    const totalRows = records.length;
    if (job.finished) return toolResult({ importId, totalRows, delivery: "finished" as const }, "This import has ended. Check its status.");
    const batch = Array.from({ length: Math.ceil(totalRows / rowsPerMessage) }, (_, n) => ({
      body: { importId, tenant, firstRow: n * rowsPerMessage + 1 }, contentType: "json" as const,
    }));
    try {
      await queue.sendBatch(batch);
    } catch {
      return toolResult({ importId, totalRows, delivery: "uncertain" as const },
        `Delivery for import ${importId} could not be confirmed. Check its status or retry the same CSV with the original key or this importId.`);
    }
    return toolResult({ importId, totalRows, delivery: "queued" as const }, `Queued ${totalRows} rows as ${importId}. Check progress with get_import_status.`);
  }, "Could not prepare the import. Try again."));

  server.registerTool("get_import_status", {
    description: "Check one of your imports in the connected company. Shows successful rows and the first ten failures by data-row number, excluding the CSV header.",
    inputSchema: importIdInput,
    outputSchema: importStatusResult,
    annotations: read,
  }, ({ importId }) => recover(async () => {
    const status = await importStatus(withCompany, importId, ctx.userId);
    if (!status) return toolError("That import is unavailable for this account.");
    return toolResult(status, `Import ${status.status}. ${status.rowsDone} saved, ${status.rowsFailed} failed, ${status.totalRows} total.`);
  }, "Could not check this import. Try again."));
}
