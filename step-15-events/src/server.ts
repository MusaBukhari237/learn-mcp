import { McpServer } from "@modelcontextprotocol/server";
import { registerSettingsTools, type SettingsCache } from "./company-settings";
import type { CompanySql } from "./db";
import type { Embedder } from "./embedder";
import type { Announce } from "./announce";
import { registerDraftTools } from "./draft-tools";
import { registerEventTools } from "./events-tools";
import { eventsExtension } from "./events-contracts";
import { registerImportTools, type ImportProducer } from "./import-tools";
import { registerOrderTools } from "./order-tools";
import { registerReportTools, type ReportWorkflow } from "./report-tools";
import { registerPlaybookTools } from "./playbook";
import { attachSkills } from "./skills";
import { tasksExtension } from "./tasks";
import { registerWidgetResources } from "./widget-resources";
import { registerSearchTools } from "./search-tools";
import { registerSalesTools } from "./sales-tools";
import type { FindReportPrincipal } from "./report-data";
import type { TenantContext } from "./tenant";
import type { UserStateClient } from "./user-state-client";
import { limitWriteTools } from "./write-limit";

export interface ServerDeps {
  ctx: TenantContext;
  /** The company's database, already routed by tier. Tools never see which one it is. */
  withCompany: CompanySql;
  cache: SettingsCache;
  /** Turns a question or a rule into numbers. Workers AI when deployed, a deterministic one in tests. */
  embedder: Embedder;
  /** This user's own Durable Object: the draft order and the write-call count. Named from the verified company and user. */
  userState: UserStateClient;
  importQueue: ImportProducer;
  /** Publishes the outbox after an order is saved. Never fails the call that made the order. */
  announce: Announce;
  reportWorkflow: ReportWorkflow;
  findReportPrincipal: FindReportPrincipal;
  /** Tools that need the auth database (members, invitations). Absent in database-only tests. */
  registerMembership?: (server: McpServer) => void;
}

// One server per request, built from the tenant context. The tenant is fixed here, once.
export function buildServer({ ctx, withCompany, cache, embedder, userState, importQueue, announce, reportWorkflow, findReportPrincipal, registerMembership }: ServerDeps) {
  const server = new McpServer({ name: "learn-mcp-step-15", version: "1.0.0" }, {
    // The server says which extensions it speaks. A task is only ever returned to a client that says it understands tasks.
    capabilities: { tools: { listChanged: false }, extensions: { [tasksExtension]: {}, [eventsExtension]: { listChanged: false } } },
  });
  // First, so every tool registered below that changes something is behind the per-user write limit.
  limitWriteTools(server, userState);
  registerSalesTools(server, withCompany);
  registerWidgetResources(server);
  registerOrderTools(server, ctx, withCompany, cache, announce);
  registerDraftTools(server, ctx, withCompany, userState, announce);
  registerEventTools(server, ctx, withCompany, cache);
  registerImportTools(server, ctx, withCompany, importQueue);
  registerReportTools(server, ctx, withCompany, reportWorkflow, cache, findReportPrincipal);
  registerSettingsTools(server, ctx, withCompany, cache);
  registerPlaybookTools(server, ctx, withCompany);
  attachSkills(server, withCompany);
  registerSearchTools(server, ctx, withCompany, embedder);
  registerMembership?.(server);
  return server;
}
