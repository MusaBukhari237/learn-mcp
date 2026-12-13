import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { CompanySql, Sql } from "./db";
import { canAdminister, tenantKey, type TenantContext } from "./tenant";
import { read, recover, toolError, toolResult } from "./tool-result";

export const settingsSchema = z.object({
  currency: z.string().regex(/^[A-Z]{3}$/).describe("Three-letter currency code, for example USD."),
  fiscalYearStartMonth: z.number().int().min(1).max(12).describe("Month the fiscal year starts, 1 to 12."),
  salesThresholdCents: z.number().int().min(0).max(100_000_000_000).describe("Order total in cents above which a sale needs a closer look."),
});
export type Settings = z.infer<typeof settingsSchema>;

export const defaultSettings: Settings = { currency: "USD", fiscalYearStartMonth: 1, salesThresholdCents: 100_000 };

/** The slice of Workers KV that the cache needs, so tests can use a plain Map. */
export interface SettingsCache {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options: { expirationTtl: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

const cacheSeconds = 60; // KV's minimum. A change shows up everywhere within a minute, at most.

async function readRow(sql: Sql, orgId: string) {
  const { rows } = await sql.query<Settings>(`
    SELECT currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold_cents::bigint::float8 AS "salesThresholdCents"
    FROM company_settings WHERE org_id = $1
  `, [orgId]);
  return rows[0] ? settingsSchema.parse(rows[0]) : null;
}

export async function getSettings(ctx: TenantContext, withCompany: CompanySql, cache: SettingsCache) {
  const key = tenantKey(ctx, "settings");
  try {
    const cached = settingsSchema.safeParse(JSON.parse(await cache.get(key) ?? "null"));
    if (cached.success) return { settings: cached.data, source: "cache" as const };
  } catch { /* A cache that fails or holds junk is only a cache miss. */ }
  const stored = await withCompany((sql, orgId) => readRow(sql, orgId));
  const settings = stored ?? defaultSettings;
  try { await cache.put(key, JSON.stringify(settings), { expirationTtl: cacheSeconds }); } catch { /* cache is optional */ }
  return { settings, source: stored ? "database" as const : "default" as const };
}

export const settingsUpdate = z.strictObject({
  currency: settingsSchema.shape.currency.optional(),
  fiscalYearStartMonth: settingsSchema.shape.fiscalYearStartMonth.optional(),
  salesThresholdCents: settingsSchema.shape.salesThresholdCents.optional(),
}).refine((value) => Object.values(value).some((entry) => entry !== undefined), "Change at least one setting.");

export async function updateSettings(ctx: TenantContext, withCompany: CompanySql, cache: SettingsCache, change: z.infer<typeof settingsUpdate>) {
  const saved = await withCompany(async (sql, orgId) => {
    const { rows } = await sql.query<Settings>(`
      INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold_cents, updated_by)
      VALUES ($1, COALESCE($2::text, $6), COALESCE($3::int, $7), COALESCE($4::bigint, $8), $5)
      ON CONFLICT (org_id) DO UPDATE SET currency = COALESCE($2, company_settings.currency),
        fiscal_year_start_month = COALESCE($3, company_settings.fiscal_year_start_month),
        sales_threshold_cents = COALESCE($4, company_settings.sales_threshold_cents),
        updated_by = excluded.updated_by, updated_at = now()
      WHERE company_settings.org_id = $1
      RETURNING currency, fiscal_year_start_month AS "fiscalYearStartMonth", sales_threshold_cents::float8 AS "salesThresholdCents"
    `, [orgId, change.currency ?? null, change.fiscalYearStartMonth ?? null, change.salesThresholdCents ?? null,
      ctx.userId, defaultSettings.currency, defaultSettings.fiscalYearStartMonth, defaultSettings.salesThresholdCents]);
    return settingsSchema.parse(rows[0]);
  });
  // Cleared after the commit, so the next read repopulates it from the database.
  await cache.delete(tenantKey(ctx, "settings")).catch(() => undefined);
  return saved;
}

const forbidden = () => toolError("403 Forbidden. Only a company owner or admin can change settings.");

export function registerSettingsTools(server: McpServer, ctx: TenantContext, withCompany: CompanySql, cache: SettingsCache) {
  const output = z.object({ settings: settingsSchema, source: z.enum(["cache", "database", "default"]) });

  server.registerTool("get_company_settings", {
    description: "Show your connected company's settings: currency, the month its fiscal year starts and its sales threshold in cents.",
    inputSchema: z.strictObject({}),
    outputSchema: output,
    annotations: { title: "Get company settings", ...read },
  }, () => recover(async () => {
    const data = await getSettings(ctx, withCompany, cache);
    return toolResult(data, `Settings for your company (${data.source}).`);
  }, "Could not read the company settings. Try again."));

  server.registerTool("update_company_settings", {
    description: "Change your connected company's settings. Company owners and admins only. Send only the settings you want to change.",
    inputSchema: settingsUpdate,
    outputSchema: z.object({ settings: settingsSchema }),
    annotations: { title: "Update company settings", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, (input) => recover(async () => {
    if (!canAdminister(ctx)) return forbidden();
    const settings = await updateSettings(ctx, withCompany, cache, input);
    return toolResult({ settings }, "Company settings updated.");
  }, "Could not update the company settings. Try again."));
}
