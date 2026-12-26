import { queueSuffix } from "./resource-names";
import { webhook } from "./checkout";
import { tenantObjectName } from "./tenant";
import { meter } from "./billing-tools";
export { MonthlyUsage } from "./usage";
import { requireMcpAuth } from "@better-auth/mcp";
import { createMcpHandler } from "agents/mcp/server";
import { DurableObject, env, exports, tracing } from "cloudflare:workers";
import { z } from "zod";
import { authBasePath, configuredOrigin, createAuth } from "./auth";
import { checkRegistration, isExposedAuthRoute, registrationPath } from "./auth-routes";
import { allScopes, salesScope } from "./scopes";
import { checkClaims, invalidTokenResponse } from "./token-checks";
import { authUiScript, isAuthPage, renderAuthPage, renderInvitationPage, selectCompany } from "./auth-pages";
import { registerCompanyTools } from "./company-tools";
import { getSettings } from "./company-settings";
import { acceptInvitation } from "./invitations";
import { embedderFor } from "./embedder";
import { companyEventsFor } from "./company-events-client";
import { consumeEventDeliveries, sweepOutbox } from "./events-consumer";
import { publishEvents } from "./events-delivery";
import { handleEventsRequest } from "./events-gateway";
import { consumeImports } from "./import-consumer";
import { eventDlqName, eventQueueName } from "./resource-names";
import { buildServer } from "./server";
import { handleTaskRequest } from "./tasks-gateway";
import { getPrincipal, tenantContextSchema, withRequestId } from "./tenant";
import { tenantDb } from "./tenant-router";
import { userStateFor } from "./user-state-client";
import { inRunner } from "./request-runner";

// The Durable Object classes are part of this Worker, so they are exported from the entry module (and declared in cloudflare.config.ts).
export { UserState } from "./user-state";
export { CompanyEvents } from "./company-events";
export { GenerateSalesReport } from "./report-workflow";

const claimsSchema = z.object({
  sub: z.string().min(1),
  azp: z.string().min(1),
  stockroom_org_id: z.string().min(1),
  scope: z.string(),
  exp: z.number(),
});

function account(ctx:import("./tenant").TenantContext) {
 const usage=exports.MonthlyUsage.getByName(tenantObjectName(ctx,"company"));
 return {reserve:(limit:number,cost:number)=>usage.reserve(limit,cost),listed:String(env.LISTED)==="true",origin:env.BETTER_AUTH_URL,key:env.STRIPE_KEY};
}
const handler = createMcpHandler(({ authInfo }) => {
  // The tenant context was resolved once for this request, from the verified token and the
  // membership table. Nothing below reads a company from tool input.
  const ctx = tenantContextSchema.parse(authInfo?.extra);
  const origin = configuredOrigin(env.BETTER_AUTH_URL);
  return buildServer({
    billing: account(ctx),
    ctx,
    withCompany: (fn, options) => tracing.enterSpan("db.transaction", () => tenantDb(env, ctx)(fn, options)),
    cache: env.SETTINGS_KV,
    embedder: embedderFor(env),
    // The user's own object, named org:<orgId>:user:<userId> from the verified token, never from tool input.
    userState: userStateFor(exports.UserState, ctx),
    importQueue: { sendBatch: batch => tracing.enterSpan("queue.import", () => env.ORDER_IMPORTS.sendBatch([...batch])) },
    // After an order is saved: publish its event now. A failure leaves it in the outbox for the schedule, and never fails the order.
    announce: async () => {
      try {
        await publishEvents(tenantDb(env, ctx), companyEventsFor(exports.CompanyEvents, ctx), env.EVENT_DELIVERIES);
      } catch {
        console.warn("Events are waiting in the outbox for the next attempt.");
      }
    },
    reportWorkflow: {
      get: id => env.SALES_REPORT.get(id),
      createBatch: jobs => tracing.enterSpan("workflow.report", () => env.SALES_REPORT.createBatch(jobs)),
    },
    // A person's role in this company right now, read from the auth database each time it is asked.
    authority: (userId) => getPrincipal(env.AUTH_DB, userId, ctx.orgId),
    confirmationSecret: env.CONFIRMATION_SECRET,
    registerMembership: (server) => registerCompanyTools(
      server, ctx, env.AUTH_DB, () => createAuth(env.AUTH_DB, origin, env.BETTER_AUTH_SECRET), origin,
    ),
  });
}, { route: "/mcp", corsOptions: false });

const discoveryPaths = new Set([
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/mcp",
  "/.well-known/oauth-authorization-server",
  "/.well-known/openid-configuration",
]);

function privateResponse(response: Response) {
  const headers = new Headers(response.headers);
  headers.set("Cache-Control", "no-store");
  return new Response(response.body, { status: response.status, headers });
}

const app = {
  // Order imports and event deliveries each have their own queue.
  queue: (batch: MessageBatch<unknown>, env: Env): Promise<void> =>
    batch.queue === eventQueueName + queueSuffix(env) || batch.queue === eventDlqName + queueSuffix(env) ? consumeEventDeliveries(batch, env) : consumeImports(batch, env),
  scheduled: async (_controller: ScheduledController, env: Env) => { await sweepOutbox(env); },
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if(path==="/billing/return")return new Response("Return to your chat and check get_my_plan. Payment is confirmed only by Stripe.");
    if(path==="/billing/webhook" && request.method==="POST")return webhook(request,env.STRIPE_WEBHOOK_SECRET,[env.HYPERDRIVE,env.HYPERDRIVE_DEDICATED_1]);
    if (request.method === "GET" && path === "/auth-ui.js") return authUiScript();

    const mcp = path === "/mcp";
    const authApi = path.startsWith(`${authBasePath}/`) || discoveryPaths.has(path);
    const authPage = request.method === "GET" && isAuthPage(path);
    const companySelection = request.method === "POST" && path === "/select-company";
    const invitationPage = request.method === "GET" && path === "/accept-invitation";
    const invitationAccept = request.method === "POST" && path === "/accept-invitation";
    if (!mcp && !authApi && !authPage && !companySelection && !invitationPage && !invitationAccept) {
      return new Response("Not found", { status: 404 });
    }

    let origin: string;
    let auth: ReturnType<typeof createAuth>;
    try {
      origin = configuredOrigin(env.BETTER_AUTH_URL);
      auth = createAuth(env.AUTH_DB, origin, env.BETTER_AUTH_SECRET);
    } catch (error) {
      console.error(error instanceof Error ? error.message : "Authentication setup failed.");
      return new Response("Authentication is unavailable.", { status: 503 });
    }
    if (url.origin !== origin) return new Response("Unexpected request origin.", { status: 403 });
    if (authApi && path.startsWith(`${authBasePath}/`)) {
      // Only the few endpoints the sign-in page and the OAuth flow use are reachable (auth-routes.ts).
      if (!isExposedAuthRoute(request.method, path)) return new Response("Not found", { status: 404 });
      if (request.method === "POST" && path === registrationPath) {
        const checked = await checkRegistration(request);
        if ("refused" in checked) return checked.refused;
        return auth.handler(checked.request);
      }
    }
    if (authApi) return auth.handler(request);
    if (authPage) return renderAuthPage(request, auth, env.AUTH_DB);
    if (companySelection) return selectCompany(request, auth, env.AUTH_DB, origin);
    if (invitationPage) return renderInvitationPage(request, auth);
    if (invitationAccept) {
      if (request.headers.get("Origin") !== origin) return new Response("Forbidden", { status: 403 });
      return acceptInvitation(auth, env.AUTH_DB, request);
    }

    const browserOrigin = request.headers.get("Origin");
    if (browserOrigin && browserOrigin !== origin) {
      return new Response("Browser origin is not allowed.", { status: 403 });
    }
    const resource = new URL("/mcp", origin);
    const resourceMetadataUrl = new URL("/.well-known/oauth-protected-resource/mcp", origin).href;
    const protectedRequest = requireMcpAuth(auth, async (verifiedRequest, claims) => {
      // The library has checked the signature, issuer, audience and scope. This is the second check, on the claims
      // themselves: the token must be for this server, still valid, and bound to a company (token-checks.ts).
      if (checkClaims(claims, { issuer: origin, resource: resource.href, nowSeconds: Math.floor(Date.now() / 1000) }) !== null) {
        return invalidTokenResponse(resourceMetadataUrl);
      }
      const identity = claimsSchema.safeParse(claims);
      if (!identity.success) return new Response("No company is bound to this token.", { status: 403 });
      const { sub, azp, stockroom_org_id: orgId, scope, exp } = identity.data;
      const scopes = scope.split(" ");
      // Membership, role and tier are read from the database on every request.
      const principal = await getPrincipal(env.AUTH_DB, sub, orgId);
      if (!principal) return new Response("Company membership is no longer active.", { status: 403 });

      const token = verifiedRequest.headers.get("Authorization")?.split(/\s+/, 2)[1];
      if (!token) return new Response("Access token is missing.", { status: 401 });
      const ctx = withRequestId(principal);

      // The Events and Tasks extensions' messages are answered here, for this verified company and user. Everything else goes to the MCP server.
      const withCompany = tenantDb(env, ctx);
      const eventsAnswer = await handleEventsRequest(verifiedRequest, {
        ctx, withCompany, subscriptions: companyEventsFor(exports.CompanyEvents, ctx), fetch: (input, init) => fetch(input, init),
        scopes, resourceMetadataUrl,
      });
      if (eventsAnswer) return eventsAnswer;
      const taskAnswer = await handleTaskRequest(verifiedRequest, {
        meter: () => meter(withCompany,account(ctx),"generate_sales_report"),
        ctx, withCompany, workflow: env.SALES_REPORT, scopes, resourceMetadataUrl,
        isMember: async (userId) => (await getPrincipal(env.AUTH_DB, userId, orgId)) !== null,
        authority: (userId) => getPrincipal(env.AUTH_DB, userId, orgId),
        currency: async () => (await getSettings(ctx, withCompany, env.SETTINGS_KV)).settings.currency,
        userState: userStateFor(exports.UserState, ctx),
      });
      if (taskAnswer) return taskAnswer;
      return handler.fetch(verifiedRequest, {
        authInfo: {
          token,
          clientId: azp,
          scopes,
          expiresAt: exp,
          resource,
          extra: ctx,
        },
      });
    // Every token needs the base scope. A client that gets a 401 is told to ask for all three, and each tool then
    // checks the scope of its own level (scopes.ts), so a token with fewer scopes still reads but cannot write.
    }, { resource: resource.href, issuer: origin, requiredScopes: [salesScope], challengeScopes: allScopes });

    return privateResponse(await protectedRequest(request));
  },
} satisfies ExportedHandler<Env>;

/** Runs a whole request, because the free plan's CPU allowance for a Worker is too small (see request-runner.ts). It stores nothing. */
export class RequestRunner extends DurableObject<Env> {
  answer(request: Request) { return app.fetch(request, this.env); }
}

export default { ...app, fetch: (request: Request): Promise<Response> => inRunner(exports.RequestRunner, request) } satisfies ExportedHandler<Env>;
