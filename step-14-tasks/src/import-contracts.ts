import { z } from "zod";
import { createOrderInput } from "./contracts";
import { tenantEnvelopeSchema } from "./tenant";

export const csvHeader = "customer_id,ordered_on,product_id,quantity";
export const maxCsvBytes = 24_000;
export const maxImportRows = 500;
export const rowsPerMessage = 50;
export const maxReportedFailures = 10;

export const importInput = z.strictObject({
  csv: z.string().min(1).max(maxCsvBytes).describe(`CSV text. Header: ${csvHeader}. One order per data row.`),
  idempotencyKey: z.uuid().optional().describe("Generate a UUID before the first request for a confirmed import. Reuse that same key and identical CSV if the result is lost or uncertain. Use a new key only for a separately confirmed import."),
  importId: z.uuid().optional().describe("Supply instead of the key when retrying an existing import by its returned ID. Use the identical CSV."),
}).refine(({ idempotencyKey, importId }) => (idempotencyKey === undefined) !== (importId === undefined),
  "Supply either the original idempotencyKey or the existing importId.");
export type ImportInput = z.infer<typeof importInput>;
export const importIdInput = z.strictObject({ importId: z.uuid() });
export const startImportResult = z.object({
  importId: z.uuid(), totalRows: z.number().int(), delivery: z.enum(["queued", "uncertain", "finished"]),
});
export const importStatusResult = z.object({
  importId: z.uuid(),
  totalRows: z.number().int(),
  rowsDone: z.number().int(),
  rowsFailed: z.number().int(),
  failures: z.array(z.object({ row: z.number().int(), reason: z.string() })).max(maxReportedFailures),
  moreFailures: z.number().int(),
  status: z.enum(["processing", "finished", "refused"]),
  reason: z.string().nullable(),
  finished: z.boolean(),
});

export const importMessageSchema = z.strictObject({
  tenant: tenantEnvelopeSchema.strict(),
  importId: z.uuid(),
  firstRow: z.number().int().min(1).max(maxImportRows).refine((n) => (n - 1) % rowsPerMessage === 0),
});
export type ImportMessage = z.infer<typeof importMessageSchema>;

export class ImportCsvError extends Error {}

/** Read quoted fields (including escaped quotes and line breaks) and LF or CRLF record endings. */
export function readImportCsv(csv: string): string[][] {
  if (new TextEncoder().encode(csv).length > maxCsvBytes) throw new ImportCsvError(`Keep the CSV to ${maxCsvBytes} bytes.`);
  const source = csv.replace(/^\uFEFF/, "");
  const field = /"((?:[^"]|"")*)"|([^",\r\n]*)/y;
  const records: string[][] = [];
  let record: string[] = [];
  let at = 0;
  while (at < source.length) {
    field.lastIndex = at;
    const match = field.exec(source)!;
    // Five fields suffice to report the wrong column count without preserving excess fields.
    if (record.length < 5) record.push(match[1]?.replaceAll('""', '"') ?? match[2]!);
    at = field.lastIndex;
    const delimiter = source[at];
    if (delimiter === ",") {
      if (++at < source.length) continue;
      if (record.length < 5) record.push("");
    } else if (delimiter === "\r" && source[at + 1] === "\n") {
      at += 2;
    } else if (delimiter === "\n") {
      at++;
    } else if (delimiter !== undefined) {
      throw new ImportCsvError(`Check the CSV quoting or line ending at record ${records.length + 1}.`);
    }
    records.push(record);
    if (records.length > maxImportRows + 1) throw new ImportCsvError(`Import at most ${maxImportRows} data rows at once.`);
    record = [];
  }
  const [header, ...rows] = records;
  if (!header || header.length !== 4 || header.join(",") !== csvHeader) throw new ImportCsvError(`Use this exact header: ${csvHeader}.`);
  if (rows.length === 0) throw new ImportCsvError("Add at least one order row after the header.");
  return rows;
}

export function parseOrderRow(row: string[]) {
  if (row.length !== 4) return { reason: "Expected four columns." } as const;
  const [customerId, orderedOn, productId, quantity] = row.map((value) => value.trim());
  const order = createOrderInput.safeParse({
    customerId, orderedOn, items: [{ productId, quantity: /^\d+$/.test(quantity!) ? Number(quantity) : Number.NaN }],
  });
  return order.success ? { order: order.data } : { reason: "Use valid customer and product IDs, a YYYY-MM-DD date, and a quantity from 1 to 10,000." };
}
