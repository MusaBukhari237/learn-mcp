import { requireMcpAuth } from "@better-auth/mcp";
import { McpServer } from "@modelcontextprotocol/server";
import { createMcpHandler } from "agents/mcp/server";
import { DurableObject, env, exports } from "cloudflare:workers";
import { z } from "zod";
import { isPublicAuthPath, configuredOrigin, createAuth, notesScope } from "./auth";
import { authUiScript, isAuthPage, renderAuthPage, selectCompany } from "./auth-pages";
import { registerNotePrompt, registerNoteResources } from "./note-primitives";
import { NotesStore } from "./notes-store";
import { registerNotesTools } from "./notes-tools";
import { getPrincipal, notePrefix, principalSchema, registerCompanyMembers } from "./tenant";
import { inRunner } from "./request-runner";

const claimsSchema = z.object({
  sub: z.string().min(1),
  azp: z.string().min(1),
  stockroom_org_id: z.string().min(1),
  scope: z.string(),
  exp: z.number().optional(),
});

const handler = createMcpHandler(({ authInfo }) => {
  const principal = principalSchema.parse(authInfo?.extra);
  const server = new McpServer({ name: "learn-mcp-step-04", version: "1.0.0" }, {
    capabilities: {
      tools: { listChanged: false },
      resources: { listChanged: false },
      prompts: { listChanged: false },
    },
  });
  // An isolate-wide change broadcast would reveal activity across private scopes.
  const store = new NotesStore(env.NOTES, notePrefix(principal));
  registerNotesTools(server, store);
  registerNoteResources(server, store);
  registerNotePrompt(server);
  registerCompanyMembers(server, env.AUTH_DB, principal);
  return server;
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
  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    const path = url.pathname;
    if (request.method === "GET" && path === "/auth-ui.js") return authUiScript();

    const mcp = path === "/mcp";
    const authApi = isPublicAuthPath(path) || discoveryPaths.has(path);
    const authPage = request.method === "GET" && isAuthPage(path);
    const companySelection = request.method === "POST" && path === "/select-company";
    if (!mcp && !authApi && !authPage && !companySelection) {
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
    if (authApi) return auth.handler(request);
    if (authPage) return renderAuthPage(request, auth, env.AUTH_DB);
    if (companySelection) return selectCompany(request, auth, env.AUTH_DB, origin);

    const browserOrigin = request.headers.get("Origin");
    if (browserOrigin && browserOrigin !== origin) {
      return new Response("Browser origin is not allowed.", { status: 403 });
    }
    const resource = new URL("/mcp", origin);
    const protectedRequest = requireMcpAuth(auth, async (verifiedRequest, claims) => {
      const identity = claimsSchema.safeParse(claims);
      if (!identity.success) return new Response("No company is bound to this token.", { status: 403 });
      const { sub, azp, stockroom_org_id: orgId, scope, exp } = identity.data;
      const principal = await getPrincipal(env.AUTH_DB, sub, orgId);
      if (!principal) return new Response("Company membership is no longer active.", { status: 403 });

      const token = verifiedRequest.headers.get("Authorization")?.split(/\s+/, 2)[1];
      if (!token) return new Response("Access token is missing.", { status: 401 });
      return handler.fetch(verifiedRequest, {
        authInfo: {
          token,
          clientId: azp,
          scopes: scope.split(" "),
          expiresAt: exp,
          resource,
          extra: principal,
        },
      });
    }, { resource: resource.href, issuer: origin, requiredScopes: [notesScope] });

    return privateResponse(await protectedRequest(request));
  },
} satisfies ExportedHandler<Env>;

/** Runs a whole request, because the free plan's CPU allowance for a Worker is too small (see request-runner.ts). It stores nothing. */
export class RequestRunner extends DurableObject<Env> {
  answer(request: Request) { return app.fetch(request, this.env); }
}

export default { ...app, fetch: (request: Request): Promise<Response> => inRunner(exports.RequestRunner, request) } satisfies ExportedHandler<Env>;
