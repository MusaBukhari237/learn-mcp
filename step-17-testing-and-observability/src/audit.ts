import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { confirmationNeededMarker } from "./confirm";
import type { CompanySql } from "./db";
import { canAdminister, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult } from "./tool-result";

// The audit log answers "who did what, for which company, and how did it go?". One row for each tool call:
// the company, the person, the tool, the outcome, how long it took, and a short class of failure. It never
// holds the arguments, a token or any text a person typed, so reading it exposes nothing new.

export const outcomes = ["ok", "error", "refused", "needs_confirmation", "cancelled"] as const;
export type Outcome = (typeof outcomes)[number];

export interface AuditEntry {
  tool: string;
  outcome: Outcome;
  errorType: string | null;
  durationMs: number;
  /** "service" for work with no person behind it, such as a schedule. A tool call is always "user". */
  actor?: "user" | "service";
}

/** Writes one entry. The call must never fail because the log could not be written. */
export type AuditSink = (entry: AuditEntry) => Promise<void>;

export function auditSink(withCompany: CompanySql, ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): AuditSink {
  return async (entry) => {
    console.info(JSON.stringify({ event: "stockroom.tool", orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId, ...entry }));
    try {
      await withCompany((sql, orgId) => sql.query(
        `INSERT INTO audit_log (org_id, user_id, actor, request_id, tool, outcome, error_type, duration_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [orgId, ctx.userId, entry.actor ?? "user", ctx.requestId, entry.tool, entry.outcome, entry.errorType, Math.max(0, Math.round(entry.durationMs))]));
    } catch {
      // A broken log must not break the work, but it must not be silent either.
      console.warn(JSON.stringify({ event: "audit_write_failed", tool: entry.tool }));
    }
  };
}

const refusal = /^(403 |Only (a )?company owners?|Rate limit reached|That confirmation|Confirmations are not|The confirmation did not|Insufficient scope)/;

/** What happened, from the result a tool returned. The class of failure is a fixed word, never the message. */
export function classify(result: unknown): { outcome: Outcome; errorType: string | null } {
  const value = (result ?? {}) as { resultType?: string; isError?: boolean; _meta?: Record<string, unknown>; content?: Array<{ text?: string }> };
  if (value.resultType === "input_required") return { outcome: "needs_confirmation", errorType: null };
  const marker = value._meta?.[confirmationNeededMarker];
  if (marker === "required") return { outcome: "needs_confirmation", errorType: null };
  if (marker === "declined") return { outcome: "cancelled", errorType: null };
  if (!value.isError) return { outcome: "ok", errorType: null };
  const message = value.content?.find((part) => typeof part.text === "string")?.text ?? "";
  if (message.startsWith("Rate limit reached")) return { outcome: "refused", errorType: "rate_limited" };
  if (refusal.test(message)) return { outcome: "refused", errorType: message.startsWith("That confirmation") || message.startsWith("The confirmation") ? "confirmation" : "forbidden" };
  return { outcome: "error", errorType: "tool_error" };
}

const entry = z.object({
  id: z.string(),
  at: z.string(),
  userId: z.string(),
  actor: z.enum(["user", "service"]),
  tool: z.string(),
  outcome: z.enum(outcomes),
  errorType: z.string().nullable(),
  durationMs: z.number().int(),
});

export async function readAuditLog(withCompany: CompanySql, input: { limit: number; cursor?: string | undefined; tool?: string | undefined }) {
  return withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<{ id: string; at: string; userId: string; actor: "user" | "service"; tool: string; outcome: Outcome; errorType: string | null; durationMs: number }>(`
      SELECT id::text AS id, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, user_id AS "userId", actor, tool,
        outcome, error_type AS "errorType", duration_ms AS "durationMs"
      FROM audit_log
      WHERE org_id = $1 AND ($2::bigint IS NULL OR id < $2::bigint) AND ($3::text IS NULL OR tool = $3)
      ORDER BY id DESC LIMIT $4
    `, [orgId, input.cursor ?? null, input.tool ?? null, input.limit + 1]);
    const page = rows.slice(0, input.limit);
    return { entries: page, nextCursor: rows.length > input.limit ? page.at(-1)!.id : null };
  });
}

export function registerAuditTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql) {
  server.registerTool("list_audit_log", {
    description: "List the most recent tool calls made in your connected company: who called which tool, when, and whether it worked, newest first. Company owners and admins only. It never shows the arguments of a call. Pass nextCursor back as cursor for older entries.",
    inputSchema: z.strictObject({
      limit: z.number().int().min(1).max(50).default(20).describe("Maximum entries to return."),
      cursor: z.string().regex(/^\d{1,18}$/).optional().describe("The nextCursor from the previous page."),
      tool: z.string().regex(/^[a-z_]{1,64}$/).optional().describe("Only calls of this tool."),
    }),
    outputSchema: z.object({ entries: z.array(entry), nextCursor: z.string().nullable() }),
    annotations: { title: "List the audit log", ...read },
  }, (input) => recover(async () => {
    if (!canAdminister(ctx)) return toolError("403 Forbidden. Only a company owner or admin can read the audit log.");
    const page = await readAuditLog(withCompany, input);
    return toolResult(page, `${page.entries.length} audit entries.`);
  }, "Could not read the audit log. Try again."));
}
