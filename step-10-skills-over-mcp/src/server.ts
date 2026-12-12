import { McpServer } from "@modelcontextprotocol/server";
import { registerSettingsTools, type SettingsCache } from "./company-settings";
import type { CompanySql } from "./db";
import type { Embedder } from "./embedder";
import { registerOrderTools } from "./order-tools";
import { registerPlaybookTools } from "./playbook";
import { attachSkills } from "./skills";
import { registerWidgetResources } from "./widget-resources";
import { registerSearchTools } from "./search-tools";
import { registerSalesTools } from "./sales-tools";
import type { TenantContext } from "./tenant";

export interface ServerDeps {
  ctx: TenantContext;
  /** The company's database, already routed by tier. Tools never see which one it is. */
  withCompany: CompanySql;
  cache: SettingsCache;
  /** Turns a question or a rule into numbers. Workers AI when deployed, a deterministic one in tests. */
  embedder: Embedder;
  /** Tools that need the auth database (members, invitations). Absent in database-only tests. */
  registerMembership?: (server: McpServer) => void;
}

// One server per request, built from the tenant context. The tenant is fixed here, once.
export function buildServer({ ctx, withCompany, cache, embedder, registerMembership }: ServerDeps) {
  const server = new McpServer({ name: "learn-mcp-step-10", version: "1.0.0" }, {
    capabilities: { tools: { listChanged: false } },
  });
  registerSalesTools(server, withCompany);
  registerWidgetResources(server);
  registerOrderTools(server, ctx, withCompany, cache);
  registerSettingsTools(server, ctx, withCompany, cache);
  registerPlaybookTools(server, ctx, withCompany);
  attachSkills(server, withCompany);
  registerSearchTools(server, ctx, withCompany, embedder);
  registerMembership?.(server);
  return server;
}
