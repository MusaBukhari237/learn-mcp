import { registerDashboard } from "./dashboard";
import { billingTools, meter, type Billing } from "./billing-tools";
import { McpServer } from "@modelcontextprotocol/server";
import { auditSink, registerAuditTools, type AuditSink } from "./audit";
import { confirmationCodec, confirmTools } from "./confirm";
import { registerSettingsTools, type SettingsCache } from "./company-settings";
import type { CompanySql } from "./db";
import type { Embedder } from "./embedder";
import type { Announce } from "./announce";
import { registerDraftTools } from "./draft-tools";
import { registerEventTools } from "./events-tools";
import { eventsExtension } from "./events-contracts";
import { registerImportTools, type ImportProducer } from "./import-tools";
import { registerOrderTools } from "./order-tools";
import type { Authority } from "./report-data";
import { registerReportTools, type ReportWorkflow } from "./report-tools";
import { registerPlaybookTools } from "./playbook";
import { attachSkills } from "./skills";
import { tasksExtension } from "./tasks";
import { registerWidgetResources } from "./widget-resources";
import { registerSearchTools } from "./search-tools";
import { registerSalesTools } from "./sales-tools";
import type { TenantContext } from "./tenant";
import type { UserStateClient } from "./user-state-client";
import { guardTools } from "./tool-guard";
import { limitWriteTools } from "./write-limit";

export interface ServerDeps {
  billing?: Billing;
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
  /** Who a user is in this company right now. Read from the auth database each time, never remembered. */
  authority: Authority;
  /** The HMAC key that seals confirmations (a Worker secret). Without a usable one, destructive tools refuse to run. */
  confirmationSecret: string | undefined;
  /** Where tool calls are recorded. Defaults to this company's audit_log table. */
  audit?: AuditSink;
  /** Tools that need the auth database (members, invitations). Absent in database-only tests. */
  registerMembership?: (server: McpServer) => void;
}

// One server per request, built from the tenant context. The tenant is fixed here, once.
export function buildServer({ billing, ctx, withCompany, cache, embedder, userState, importQueue, announce, reportWorkflow, authority, confirmationSecret, audit, registerMembership }: ServerDeps) {
  const codec = confirmationCodec(confirmationSecret, ctx);
  const server = new McpServer({ name: "learn-mcp-step-20", version: "1.0.0" }, {
    // The server says which extensions it speaks. A task is only ever returned to a client that says it understands tasks.
    capabilities: { tools: { listChanged: false }, extensions: { [tasksExtension]: {}, [eventsExtension]: { listChanged: false } } },
    // A confirmation's state travels through the client, so it comes back only if its seal checks out (confirm.ts).
    requestState: { verify: async (state, context) => { if (!codec) throw new Error("unavailable"); return codec.verify(state, context); } },
  });
  // These wrap registerTool, so they come before any tool is registered. Each new wrapper hands the tool to the one
  // added before it, so on a CALL the first one added is the outermost: guard (scopes, read limit, audit) runs first,
  // then the write limit, then the confirmation, then the tool itself. The audit sees every outcome, including a request
  // for confirmation, and a refused write never reaches the confirmation.
  guardTools(server, { meter: billing ? name => meter(withCompany,billing,name) : undefined, state: userState, audit: audit ?? auditSink(withCompany, ctx) });
  limitWriteTools(server, userState);
  confirmTools(server, { costly: !!billing, ctx, secret: confirmationSecret, state: userState });
  if(billing)billingTools(server,ctx,withCompany,billing,confirmationSecret);
  registerSalesTools(server, withCompany);
  registerWidgetResources(server);
  registerDashboard(server,ctx,withCompany,cache);
  registerOrderTools(server, ctx, withCompany, cache, announce);
  registerDraftTools(server, ctx, withCompany, userState, announce);
  registerEventTools(server, ctx, withCompany, cache);
  registerImportTools(server, ctx, withCompany, importQueue);
  registerReportTools(server, ctx, withCompany, reportWorkflow, cache, authority);
  registerSettingsTools(server, ctx, withCompany, cache);
  registerPlaybookTools(server, ctx, withCompany);
  registerAuditTools(server, ctx, withCompany);
  attachSkills(server, withCompany);
  registerSearchTools(server, ctx, withCompany, embedder);
  registerMembership?.(server);
  return server;
}
