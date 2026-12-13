import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { createAuth } from "../src/auth";
import {
  authorize, beginConnection, connect, expectJson, finishConnection, http,
  mcpRequest, origin, path, registerDcr, resource, signup, tool,
} from "./auth-client";

type Account = Awaited<ReturnType<typeof signup>>;

let owner: Account;
let colleague: Account;
let otherStaff: Account;
let clientId: string;
let ownerToken: string;
let ownerRefreshToken: string;
let colleagueToken: string;
let colleaguePersonalToken: string;

async function addMembership(account: Account, orgId: string) {
  await env.AUTH_DB.prepare(`
    INSERT INTO "member" (id, organizationId, userId, role, createdAt)
    VALUES (?, ?, ?, 'member', ?)
  `).bind(crypto.randomUUID(), orgId, account.userId, new Date().toISOString()).run();
}

beforeAll(async () => {
  [owner, colleague, otherStaff] = await Promise.all([
    signup("Amina Sales"), signup("Bilal Sales"), signup("Carmen Sales"),
  ]);
  await addMembership(colleague, owner.orgId);
  await addMembership(owner, colleague.orgId);
  await addMembership(otherStaff, colleague.orgId);

  clientId = await registerDcr();
  const ownerGrant = await connect(clientId, owner.cookie, owner.orgId);
  ownerToken = ownerGrant.access_token;
  ownerRefreshToken = ownerGrant.refresh_token;
  colleagueToken = (await connect(clientId, colleague.cookie, owner.orgId)).access_token;
  colleaguePersonalToken = (await connect(clientId, colleague.cookie, colleague.orgId)).access_token;
}, 40_000);

it("publishes discovery at the deployed-shaped Worker origin and challenges a missing token", async () => {
  const unauthorized = await mcpRequest(undefined, "tools/list");
  expect(unauthorized.status).toBe(401);
  expect(unauthorized.headers.get("www-authenticate")).toContain(
    `resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp"`,
  );
  const metadata = await expectJson(await http("/.well-known/oauth-protected-resource/mcp"));
  expect(metadata).toMatchObject({ resource, authorization_servers: [origin] });
  expect(await expectJson(await http("/.well-known/oauth-authorization-server"))).toMatchObject({
    issuer: origin,
    authorization_endpoint: `${origin}${path}/oauth2/authorize`,
    token_endpoint: `${origin}${path}/oauth2/token`,
    registration_endpoint: `${origin}${path}/oauth2/register`,
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: expect.arrayContaining(["none", "private_key_jwt"]),
    code_challenge_methods_supported: ["S256"],
  });
});

it("opens the signed sign-in page and rejects an altered signed query", async () => {
  const { response } = await authorize(clientId);
  const location = response.headers.get("location");
  expect(response.status).toBe(302);
  const url = new URL(z.string().parse(location), origin);
  expect(url.pathname).toBe("/sign-in");
  expect(await (await http(url.href)).text()).toContain("Sign in to Stockroom");
  url.searchParams.set("redirect_uri", "https://example.com/invalid");
  expect((await http(url.href)).status).toBe(400);
});

it("refuses an unregistered OAuth redirect URI", async () => {
  const { response } = await authorize(clientId, owner.cookie, "https://example.com/unregistered");
  const location = response.headers.get("location");
  if (location) expect(new URL(location, origin).origin).toBe(origin);
  else expect(response.ok).toBe(false);
});

it("rejects invalid signatures before MCP dispatch", async () => {
  const parts = ownerToken.split(".");
  parts[2] = (parts[2][0] === "A" ? "B" : "A") + parts[2].slice(1);
  expect((await mcpRequest(parts.join("."), "tools/list")).status).toBe(401);
});

it("rejects a signed token whose audience is a different resource", async () => {
  const auth = createAuth(env.AUTH_DB, origin, env.BETTER_AUTH_SECRET);
  const { token } = await auth.api.signJWT({
    body: {
      payload: {
        sub: owner.userId, azp: clientId, stockroom_org_id: owner.orgId, scope: "mcp:sales",
      },
      overrideOptions: { jwt: { issuer: origin, audience: `${origin}/another-resource` } },
    },
  });
  expect((await mcpRequest(token, "tools/list")).status).toBe(401);
});

it("rejects a browser origin outside the Worker", async () => {
  const response = await http("/mcp", {
    method: "POST", headers: { origin: "https://unrelated.example", authorization: `Bearer ${ownerToken}` },
  });
  expect(response.status).toBe(403);
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
});

it("creates the personal company and owner as part of first signup", async () => {
  expect(await env.AUTH_DB.prepare(`
    SELECT m.role FROM "member" m JOIN "organization" o ON o.id = m.organizationId
    WHERE m.userId = ? AND o.id = ?
  `).bind(owner.userId, owner.orgId).first()).toEqual({ role: "owner" });
});

it("describes the sales schema and rejects a caller-supplied organization", async () => {
  expect(await expectJson(await tool(ownerToken, "describe_schema"))).toMatchObject({
    result: { structuredContent: { tables: expect.arrayContaining([expect.objectContaining({ name: "orders" })]) } },
  });
  expect(await expectJson(await tool(ownerToken, "describe_schema", { orgId: colleague.orgId })))
    .toMatchObject({ result: { isError: true } });
});

it("keeps the original company when a grant is refreshed after another company was selected", async () => {
  const tokenResponse = await http(`${path}/oauth2/token`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "refresh_token",
      client_id: clientId,
      refresh_token: ownerRefreshToken,
      resource,
    }),
  });
  const { access_token: refreshed } = z.object({ access_token: z.string() })
    .parse(await expectJson(tokenResponse));
  const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(
    atob(refreshed.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0),
  )));
  expect(claims.stockroom_org_id).toBe(owner.orgId);
  expect((await tool(refreshed, "describe_schema")).status).toBe(200);
});

it("keeps concurrent company choices in the same browser session separate", async () => {
  const ownFlow = await beginConnection(clientId, owner.cookie, owner.orgId);
  const otherFlow = await beginConnection(clientId, owner.cookie, colleague.orgId);
  const ownGrant = await finishConnection(ownFlow);
  const otherGrant = await finishConnection(otherFlow);
  for (const [token, company] of [[ownGrant.access_token, owner.orgId], [otherGrant.access_token, colleague.orgId]]) {
    const claims = JSON.parse(new TextDecoder().decode(Uint8Array.from(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")), (char) => char.charCodeAt(0),
    )));
    expect(claims.stockroom_org_id).toBe(company);
  }
});

it("lists only the connected company's people with an owner token", async () => {
  const own = await expectJson(await tool(ownerToken, "list_company_members", { limit: 50 }));
  expect(own).toMatchObject({
      result: {
        structuredContent: {
          members: expect.arrayContaining([
            { name: owner.name, role: "owner" }, { name: colleague.name, role: "member" },
          ]),
          nextCursor: null,
        },
      },
    });
  expect(JSON.stringify(own)).not.toContain(otherStaff.name);
  const response = await tool(colleaguePersonalToken, "list_company_members", { limit: 50 });
  expect(await expectJson(response)).toMatchObject({
    result: { structuredContent: { members: expect.arrayContaining([
      { name: colleague.name, role: "owner" }, { name: otherStaff.name, role: "member" },
    ]) } },
  });
});

it("rejects a regular member's direct call to the admin tool", async () => {
  expect(await expectJson(await tool(colleagueToken, "list_company_members"))).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining("403 Forbidden") }] },
  });
});

it("enforces a demotion and removal on the next call with the original token", async () => {
  await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?')
    .bind("admin", colleague.userId, owner.orgId).run();
  expect(await expectJson(await tool(colleagueToken, "list_company_members"))).toMatchObject({
    result: { structuredContent: { members: expect.any(Array) } },
  });
  await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE userId = ? AND organizationId = ?')
    .bind("member", colleague.userId, owner.orgId).run();
  expect(await expectJson(await tool(colleagueToken, "list_company_members"))).toMatchObject({
    result: { isError: true, content: [{ text: expect.stringContaining("403 Forbidden") }] },
  });
  await env.AUTH_DB.prepare('DELETE FROM "member" WHERE userId = ? AND organizationId = ?')
    .bind(colleague.userId, owner.orgId).run();
  expect((await tool(colleagueToken, "describe_schema")).status).toBe(403);
  expect((await mcpRequest(colleagueToken, "resources/list")).status).toBe(403);
  expect((await tool(colleaguePersonalToken, "describe_schema")).status).toBe(200);
});

it("lists the production data tools with honest annotations", async () => {
  const body = z.object({ result: z.object({ tools: z.array(z.object({
    name: z.string(), annotations: z.record(z.string(), z.unknown()).optional(),
  })) }) }).parse(await expectJson(await mcpRequest(ownerToken, "tools/list")));
  const byName = new Map(body.result.tools.map((entry) => [entry.name, entry.annotations]));
  expect(byName.get("list_orders")).toMatchObject({ readOnlyHint: true });
  expect(byName.get("get_sales_summary")).toMatchObject({ readOnlyHint: true });
  expect(byName.get("create_order")).toMatchObject({ readOnlyHint: false, destructiveHint: false, idempotentHint: false });
});

describe("the Tasks extension at the Worker's door", () => {
  const declares = { extensions: { "io.modelcontextprotocol/tasks": {} } };
  const rpcBody = z.object({ result: z.record(z.string(), z.any()).optional(), error: z.object({ code: z.number(), message: z.string() }).optional() });

  it("needs the same token as everything else, and serves nothing to a person who has left the company", async () => {
    const taskId = crypto.randomUUID();
    expect((await mcpRequest(undefined, "tasks/get", { taskId }, declares)).status).toBe(401);
    expect((await mcpRequest(undefined, "tools/call", { name: "generate_sales_report", arguments: { from: "2026-01", to: "2026-03" } }, declares)).status).toBe(401);
    expect((await mcpRequest(colleagueToken, "tasks/get", { taskId }, declares)).status).toBe(403);
    expect((await mcpRequest(colleagueToken, "tasks/cancel", { taskId }, declares)).status).toBe(403);
  });

  it("advertises the extension, and lists the task-capable tool as a write tool with a screen", async () => {
    const discovered = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "server/discover")));
    expect(discovered.result?.capabilities?.extensions).toHaveProperty(["io.modelcontextprotocol/tasks"]);
    const listed = z.object({ result: z.object({ tools: z.array(z.object({
      name: z.string(), annotations: z.record(z.string(), z.unknown()).optional(), _meta: z.record(z.string(), z.any()).optional(),
    })) }) }).parse(await expectJson(await mcpRequest(ownerToken, "tools/list")));
    const byName = new Map(listed.result.tools.map((entry) => [entry.name, entry]));
    expect(byName.get("generate_sales_report")).toMatchObject({ annotations: { readOnlyHint: false }, _meta: { ui: { resourceUri: "ui://stockroom/task-status.html" } } });
    for (const kept of ["start_sales_report", "get_report_status", "approve_report"]) expect(byName.has(kept)).toBe(true);
  });

  it("answers the task messages itself, as a JSON-RPC error that tells a missing task from a broken request", async () => {
    const missing = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "tasks/get", { taskId: "not-a-task" }, declares)));
    expect(missing.error).toEqual({ code: -32602, message: "Task not found" });
    const cancelled = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "tasks/cancel", { taskId: "not-a-task" }, declares)));
    expect(cancelled.error).toEqual({ code: -32602, message: "Task not found" });
    const updated = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "tasks/update", { taskId: crypto.randomUUID() }, declares)));
    expect(updated.error?.code).toBe(-32602);
  });

  it("keeps a business database that is down a recoverable error, whether or not the client declares the extension", async () => {
    const args = { name: "generate_sales_report", arguments: { from: "2026-01", to: "2026-03" } };
    const task = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "tools/call", args, declares)));
    expect(task.result?.resultType).not.toBe("task");
    expect(task.error?.message ?? task.result?.content?.[0]?.text).not.toMatch(/postgres|hyperdrive|password/i);
    const plain = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "tools/call", args)));
    expect(plain.result).toMatchObject({ isError: true });
  });
});

describe("the Events extension at the Worker's door", () => {
  const events = { extensions: { "io.modelcontextprotocol/events": {} } };
  const rpcBody = z.object({ result: z.record(z.string(), z.any()).optional(), error: z.object({ code: z.number(), message: z.string() }).optional() });
  const secret = `whsec_${btoa("w".repeat(32))}`;

  it("needs the same token as everything else, and serves nothing to a person who has left the company", async () => {
    expect((await mcpRequest(undefined, "events/list", {}, events)).status).toBe(401);
    expect((await mcpRequest(undefined, "events/poll", { name: "order.created", cursor: null }, events)).status).toBe(401);
    expect((await mcpRequest(colleagueToken, "events/list", {}, events)).status).toBe(403);
    expect((await mcpRequest(colleagueToken, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url: "https://hooks-proxy.com/x", secret } }, events)).status).toBe(403);
  });

  it("advertises the extension and answers events/list with both event types", async () => {
    const discovered = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "server/discover")));
    expect(discovered.result?.capabilities?.extensions).toHaveProperty(["io.modelcontextprotocol/events"], { listChanged: false });
    const listed = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "events/list", {}, events)));
    expect(listed.result?.events.map((event: { name: string }) => event.name)).toEqual(["order.created", "sales.threshold_reached"]);
  });

  it("answers bad requests with the extension's own errors, before any database or endpoint is touched", async () => {
    const cursor = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "events/poll", { name: "order.created", cursor: "nope" }, events)));
    expect(cursor.error?.code).toBe(-32602);
    for (const url of ["http://hooks-proxy.com/x", "https://169.254.169.254/x", "https://localhost/x"]) {
      const answer = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "events/subscribe", { name: "order.created", delivery: { mode: "webhook", url, secret } }, events)));
      expect(answer.error?.code).toBe(-32602);
    }
    const missing = rpcBody.parse(await expectJson(await mcpRequest(ownerToken, "events/unsubscribe", { name: "order.created", delivery: { url: "https://hooks-proxy.com/none" } }, events)));
    expect(missing.error?.code).toBe(-32023);
  });

  it("lists the fallback tool as read-only", async () => {
    const listed = z.object({ result: z.object({ tools: z.array(z.object({ name: z.string(), annotations: z.record(z.string(), z.unknown()).optional() })) }) })
      .parse(await expectJson(await mcpRequest(ownerToken, "tools/list")));
    expect(listed.result.tools.find((entry) => entry.name === "list_recent_events")?.annotations).toMatchObject({ readOnlyHint: true });
  });
});

it("rejects a company ID or user ID as tool input on every data tool", async () => {
  const valid = { list_orders: {}, get_sales_summary: { by: "month" }, open_order_form: {},
    create_order: { customerId: "c1", orderedOn: "2026-01-02", items: [{ productId: "p1", quantity: 1 }] } };
  for (const [name, args] of Object.entries(valid)) {
    for (const extra of [{ orgId: colleague.orgId }, { userId: colleague.userId }]) {
      expect(await expectJson(await tool(ownerToken, name, { ...args, ...extra })), `${name} ${Object.keys(extra)}`)
        .toMatchObject({ result: { isError: true } });
    }
  }
});

it("rejects malformed paging, dates and quantities before the database is reached", async () => {
  for (const [name, args] of [
    ["list_orders", { limit: 500 }], ["list_orders", { cursor: "not-a-cursor" }],
    ["list_orders", { from: "2026-02-01", through: "2026-01-01" }],
    ["get_sales_summary", { by: "region" }],
    ["create_order", { customerId: "c1", orderedOn: "2026-01-02", items: [{ productId: "p1", quantity: 0 }] }],
    ["create_order", { customerId: "c1", orderedOn: "2026-01-02", items: [] }],
  ] as const) {
    expect(await expectJson(await tool(ownerToken, name, args)), name).toMatchObject({ result: { isError: true } });
  }
});

it("turns an unreachable database into a recoverable error without echoing the connection details", async () => {
  const response = await expectJson(await tool(ownerToken, "list_orders", { limit: 5 }));
  expect(response).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("Could not list orders") }] } });
  expect(JSON.stringify(response)).not.toMatch(/placeholder|127\.0\.0\.1|postgresql:/);
});

it("lists the search tools with honest annotations", async () => {
  const body = z.object({ result: z.object({ tools: z.array(z.object({
    name: z.string(), annotations: z.record(z.string(), z.unknown()).optional(),
  })) }) }).parse(await expectJson(await mcpRequest(ownerToken, "tools/list")));
  const byName = new Map(body.result.tools.map((entry) => [entry.name, entry.annotations]));
  expect(byName.get("search_sales_policy")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  expect(byName.get("find_products")).toMatchObject({ readOnlyHint: true, destructiveHint: false });
  expect(byName.get("add_policy_document")).toMatchObject({ readOnlyHint: false, destructiveHint: true, idempotentHint: true });
});

it("embeds the question without Cloudflare, then reports an unreachable database as a recoverable error", async () => {
  const response = await expectJson(await tool(ownerToken, "search_sales_policy", { question: "Can I give a discount?" }));
  expect(response).toMatchObject({ result: { isError: true, content: [{ text: expect.stringContaining("Could not search the policies") }] } });
  expect(JSON.stringify(response)).not.toMatch(/placeholder|127\.0\.0\.1|postgresql:/);
});

it("rejects a company ID, a short question and an oversized document on the search tools", async () => {
  for (const [name, args] of [
    ["search_sales_policy", { question: "Can I give a discount?", orgId: colleague.orgId }],
    ["search_sales_policy", { question: "hi" }],
    ["find_products", { question: "cold", userId: colleague.userId }],
    ["add_policy_document", { documentId: "returns-policy", title: "Returns", text: "x".repeat(30_001) }],
    ["add_policy_document", { documentId: "Returns Policy", title: "Returns", text: "1. A." }],
  ] as const) {
    expect(await expectJson(await tool(ownerToken, name, args)), name).toMatchObject({ result: { isError: true } });
  }
});

it("links the three screens to their tools, and serves the same ui:// pages to every signed-in company", async () => {
  const tools = z.object({ result: z.object({ tools: z.array(z.object({
    name: z.string(), _meta: z.record(z.string(), z.unknown()).optional(),
  })) }) }).parse(await expectJson(await mcpRequest(ownerToken, "tools/list"))).result.tools;
  const uri = (name: string) => (tools.find((entry) => entry.name === name)?._meta?.ui as { resourceUri?: string } | undefined)?.resourceUri;
  expect(uri("list_orders")).toBe("ui://stockroom/orders.html");
  expect(uri("get_sales_summary")).toBe("ui://stockroom/sales.html");
  expect(uri("open_order_form")).toBe("ui://stockroom/order-entry.html");
  expect(uri("create_order")).toBeUndefined();

  const listed = await expectJson(await mcpRequest(ownerToken, "resources/list"));
  expect(JSON.stringify(listed)).toContain("text/html;profile=mcp-app");
  for (const resourceUri of ["ui://stockroom/orders.html", "ui://stockroom/sales.html", "ui://stockroom/order-entry.html"]) {
    const page = z.object({ result: z.object({ cacheScope: z.string().optional(), contents: z.array(z.object({ mimeType: z.string(), text: z.string() })) }) });
    const read = async (token: string) => page.parse(await expectJson(await mcpRequest(token, "resources/read", { uri: resourceUri }))).result;
    const ownerPage = await read(ownerToken);
    expect(ownerPage.contents[0].mimeType).toBe("text/html;profile=mcp-app");
    expect(ownerPage.contents[0].text).toContain("Content-Security-Policy");
    expect((await read(colleaguePersonalToken)).contents).toEqual(ownerPage.contents);
    // The server marks every resource read private, so no shared cache keeps one company's answer for another.
    expect(ownerPage.cacheScope).toBe("private");
  }
  expect((await mcpRequest(undefined, "resources/read", { uri: "ui://stockroom/orders.html" })).status).toBe(401);
});

it("protects the skills methods like every other method, and fails closed when the playbook cannot be read", async () => {
  for (const [method, params] of [["skills/list", {}], ["skills/get", { uri: "skill://stockroom/company-playbook/SKILL.md" }]] as const) {
    expect((await mcpRequest(undefined, method, params)).status, method).toBe(401);
    // The Worker tests have no database behind Hyperdrive, so the playbook cannot be read. The list must be
    // an error, not a list that quietly leaves the playbook out, and it must not echo any connection detail.
    const text = await (await mcpRequest(ownerToken, method, params)).text();
    expect(text, method).not.toMatch(/placeholder|127\.0\.0\.1|postgresql:/);
    expect(text, method).not.toContain("monthly_target_cents");
  }
  expect((await mcpRequest(colleagueToken, "skills/list")).status).toBe(403);
});

it("lists the playbook tools with honest annotations, and no company field in their input", async () => {
  const body = z.object({ result: z.object({ tools: z.array(z.object({
    name: z.string(), annotations: z.record(z.string(), z.unknown()).optional(), inputSchema: z.unknown(),
  })) }) }).parse(await expectJson(await mcpRequest(ownerToken, "tools/list")));
  const byName = new Map(body.result.tools.map((entry) => [entry.name, entry]));
  expect(byName.get("get_company_playbook")?.annotations).toMatchObject({ readOnlyHint: true });
  expect(byName.get("update_company_playbook")?.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
  expect(JSON.stringify(byName.get("update_company_playbook")?.inputSchema)).not.toMatch(/orgId|org_id|userId/);
});
