import { env } from "cloudflare:workers";
import { beforeAll, expect, it } from "vitest";
import { z } from "zod";
import { createAuth } from "../src/auth";
import { listOutput, noteOutput } from "../src/note-schemas";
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
let ownerOtherCompanyToken: string;

const noteReply = z.object({ result: z.object({ structuredContent: noteOutput }) });
const listReply = z.object({ result: z.object({ structuredContent: listOutput }) });

async function addMembership(account: Account, orgId: string) {
  await env.AUTH_DB.prepare(`
    INSERT INTO "member" (id, organizationId, userId, role, createdAt)
    VALUES (?, ?, ?, 'member', ?)
  `).bind(crypto.randomUUID(), orgId, account.userId, new Date().toISOString()).run();
}

async function create(token: string, title = "Friday quote") {
  const response = await tool(token, "create_note", {
    title, text: "Send wholesale prices on Friday.", tags: ["follow-up"],
  });
  return noteReply.parse(await expectJson(response)).result.structuredContent.note;
}

async function list(token: string, cursor?: string, limit = 10) {
  const response = await tool(token, "list_notes", { cursor, limit });
  return listReply.parse(await expectJson(response)).result.structuredContent;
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
  ownerOtherCompanyToken = (await connect(clientId, owner.cookie, colleague.orgId)).access_token;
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
        sub: owner.userId, azp: clientId, stockroom_org_id: owner.orgId, scope: "mcp:notes",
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

it("keeps the note tools, validates input and uses the full owner key", async () => {
  const note = await create(ownerToken);
  expect(await env.NOTES.get(`org:${owner.orgId}:user:${owner.userId}:note:${note.id}`, "json"))
    .toEqual(note);
  expect(await expectJson(await tool(ownerToken, "get_note", { id: note.id }))).toMatchObject({
    result: { structuredContent: { note } },
  });
  expect(await expectJson(await tool(ownerToken, "create_note", {
    title: "Spoof", text: "Note", orgId: colleague.orgId,
  }))).toMatchObject({ result: { isError: true } });
});

it("blocks tools and resources across users and companies with a real note ID", async () => {
  const note = await create(ownerToken, "Private quote");
  await create(ownerToken, "Another private quote");
  const uri = `note://${note.id}`;
  const ownerPage = await list(ownerToken, undefined, 1);
  expect(ownerPage.nextCursor).toBeTruthy();

  for (const otherToken of [colleagueToken, colleaguePersonalToken, ownerOtherCompanyToken]) {
    expect((await list(otherToken, ownerPage.nextCursor ?? undefined)).notes).not.toContainEqual(
      expect.objectContaining({ id: note.id }),
    );
    for (const method of ["get_note", "delete_note"]) {
      expect(await expectJson(await tool(otherToken, method, { id: note.id }))).toMatchObject({
        result: { isError: true, content: [{ text: expect.stringContaining("Note not found") }] },
      });
    }
    const resources = await expectJson(await mcpRequest(otherToken, "resources/list"));
    expect(resources).toMatchObject({ result: { resources: [] } });
    const read = await mcpRequest(otherToken, "resources/read", { uri });
    expect(await read.json()).toMatchObject({ error: { message: expect.stringContaining("unavailable") } });
  }

  expect(await expectJson(await mcpRequest(ownerToken, "resources/read", { uri }))).toMatchObject({
    result: { contents: [{ uri, text: note.text, mimeType: "text/plain" }] },
  });
  expect(await expectJson(await tool(ownerToken, "delete_note", { id: note.id }))).toMatchObject({
    result: { structuredContent: { id: note.id, deleted: true } },
  });
});

it("keeps the original company when a grant is refreshed after another company was selected", async () => {
  const note = await create(ownerToken, "Refresh company proof");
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
  expect(await expectJson(await tool(refreshed, "get_note", { id: note.id }))).toMatchObject({
    result: { structuredContent: { note } },
  });
});

it("keeps concurrent company choices in the same browser session separate", async () => {
  const ownFlow = await beginConnection(clientId, owner.cookie, owner.orgId);
  const otherFlow = await beginConnection(clientId, owner.cookie, colleague.orgId);
  const ownGrant = await finishConnection(ownFlow);
  const otherGrant = await finishConnection(otherFlow);
  const note = await create(ownGrant.access_token, "Own company note");
  expect(await expectJson(await tool(otherGrant.access_token, "get_note", { id: note.id })))
    .toMatchObject({ result: { isError: true } });
  expect(await expectJson(await tool(ownerToken, "get_note", { id: note.id }))).toMatchObject({
    result: { structuredContent: { note } },
  });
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
  const note = await create(colleagueToken);
  await env.AUTH_DB.prepare('DELETE FROM "member" WHERE userId = ? AND organizationId = ?')
    .bind(colleague.userId, owner.orgId).run();

  expect((await tool(colleagueToken, "get_note", { id: note.id })).status).toBe(403);
  expect((await mcpRequest(colleagueToken, "resources/read", { uri: `note://${note.id}` })).status).toBe(403);
  expect((await mcpRequest(colleagueToken, "prompts/list")).status).toBe(403);
  expect((await tool(colleaguePersonalToken, "list_notes")).status).toBe(200);
});

it("serves the reusable prompt without embedding stored notes", async () => {
  expect(await expectJson(await mcpRequest(ownerToken, "prompts/list"))).toMatchObject({
    result: { prompts: [{ name: "summarize_notes" }] },
  });
  expect(await expectJson(await mcpRequest(ownerToken, "prompts/get", {
    name: "summarize_notes", arguments: { tag: "follow-up" },
  }))).toMatchObject({
    result: { messages: [{ content: { text: expect.stringContaining("follow-up") } }] },
  });
});
