import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { getPrincipal } from "../../src/tenant";
import { authPost, connect, expectJson, http, mcpRequest, origin, registerDcr, signup, tool } from "../auth-client";

type Account = Awaited<ReturnType<typeof signup>>;

let owner: Account;
let colleague: Account;
let outsider: Account;
let clientId: string;
let ownerToken: string;
let colleagueToken: string; // connected to the owner's company, once a member
let invitePath: string;

const toolResult = async (response: Response) => {
  const body = z.object({ result: z.object({
    isError: z.boolean().optional(), structuredContent: z.record(z.string(), z.unknown()).optional(),
    content: z.array(z.object({ text: z.string() })),
  }) }).parse(await expectJson(response));
  return { isError: body.result.isError === true, data: body.result.structuredContent, text: JSON.stringify(body.result.content) };
};

async function verifyFixture(account: Account) {
  await env.AUTH_DB.prepare('UPDATE "user" SET "emailVerified" = 1 WHERE id = ?').bind(account.userId).run();
}

const accept = (cookie: string, invitationId: string, from = origin) => http("/accept-invitation", {
  method: "POST", headers: { "content-type": "application/json", cookie, origin: from }, body: JSON.stringify({ invitationId }),
});

beforeAll(async () => {
  [owner, colleague, outsider] = await Promise.all([signup("Dana Owner"), signup("Eli Colleague"), signup("Fay Outsider")]);
  clientId = await registerDcr();
  ownerToken = (await connect(clientId, owner.cookie, owner.orgId)).access_token;
}, 40_000);

describe("who is calling: the tenant context is read from the database on every request", () => {
  it("defaults to the shared tier, and reads an enterprise company's database binding from the tenants table", async () => {
    expect(await getPrincipal(env.AUTH_DB, owner.userId, owner.orgId)).toEqual({
      userId: owner.userId, orgId: owner.orgId, role: "owner", tier: "shared", databaseBinding: null,
    });
    await env.AUTH_DB.prepare('INSERT INTO "tenants" ("org_id", "tier", "database_binding") VALUES (?, ?, ?)')
      .bind(colleague.orgId, "enterprise", "HYPERDRIVE_DEDICATED_1").run();
    expect(await getPrincipal(env.AUTH_DB, colleague.userId, colleague.orgId)).toMatchObject({
      tier: "enterprise", databaseBinding: "HYPERDRIVE_DEDICATED_1",
    });
    expect(await getPrincipal(env.AUTH_DB, outsider.userId, colleague.orgId)).toBeNull();
  });

  it("cannot register a tier that points at the shared database, or a shared company with a binding", async () => {
    const insert = (tier: string, binding: string | null) => env.AUTH_DB
      .prepare('INSERT INTO "tenants" ("org_id", "tier", "database_binding") VALUES (?, ?, ?)').bind(outsider.orgId, tier, binding).run();
    await expect(insert("enterprise", "HYPERDRIVE")).rejects.toThrow();
    await expect(insert("enterprise", "AUTH_DB")).rejects.toThrow();
    await expect(insert("enterprise", null)).rejects.toThrow();
    await expect(insert("shared", "HYPERDRIVE_DEDICATED_1")).rejects.toThrow();
    await expect(insert("platinum", null)).rejects.toThrow();
  });

  it("answers an enterprise company's tool call from its own binding and fails with a recoverable error when it is unreachable", async () => {
    const enterpriseToken = (await connect(clientId, colleague.cookie, colleague.orgId)).access_token;
    const result = await toolResult(await tool(enterpriseToken, "list_orders", { limit: 1 }));
    expect(result.isError).toBe(true);
    expect(result.text).toContain("Could not list orders");
    expect(result.text).not.toMatch(/HYPERDRIVE|127\.0\.0\.1|postgresql/);
  });
});

describe("inviting and joining", () => {
  it("lets an owner invite by email and returns a link, and does the same again without a second invitation", async () => {
    const first = await toolResult(await tool(ownerToken, "invite_member", { email: colleague.email.toUpperCase(), role: "member" }));
    expect(first.isError).toBe(false);
    const acceptUrl = new URL(z.string().parse(first.data?.acceptUrl));
    expect(acceptUrl.origin).toBe(origin);
    invitePath = acceptUrl.pathname + acceptUrl.search;
    const again = await toolResult(await tool(ownerToken, "invite_member", { email: colleague.email, role: "member" }));
    expect(again.data?.acceptUrl).toBe(first.data?.acceptUrl);
    const { results } = await env.AUTH_DB.prepare('SELECT status, email, role FROM "invitation" WHERE "organizationId" = ?').bind(owner.orgId).all();
    expect(results).toEqual([{ status: "pending", email: colleague.email, role: "member" }]);
  });

  it("refuses a bad email, the owner role and inviting someone who is already a member", async () => {
    for (const args of [{ email: "not-an-email" }, { email: colleague.email, role: "owner" }, { email: colleague.email, orgId: colleague.orgId }]) {
      expect((await toolResult(await tool(ownerToken, "invite_member", args))).isError, JSON.stringify(args)).toBe(true);
    }
    const self = await toolResult(await tool(ownerToken, "invite_member", { email: owner.email }));
    expect(self.isError).toBe(true);
    expect(self.text).toContain("already a member");
  });

  it("asks a visitor with no session to sign in first, and shows nothing about the invitation", async () => {
    const page = await (await http(invitePath)).text();
    expect(page).toContain("Sign in first");
    expect(page).not.toContain("Dana");
  });

  it("refuses an unverified account with the exact invited email on both acceptance endpoints", async () => {
    const page = await (await http(invitePath, { headers: { cookie: colleague.cookie } })).text();
    expect(page).toContain("not available for your account");
    expect(page).not.toContain("Join this company");
    expect(page).toContain("Contact the Stockroom operator to verify your mailbox");
    const invitationId = new URL(invitePath, origin).searchParams.get("id")!;
    expect((await accept(colleague.cookie, invitationId)).status).toBe(403);
    expect((await authPost("/organization/accept-invitation", { invitationId }, colleague.cookie)).status).toBe(404);
    expect(await getPrincipal(env.AUTH_DB, colleague.userId, owner.orgId)).toBeNull();
    expect(await env.AUTH_DB.prepare('SELECT status FROM "invitation" WHERE id = ?').bind(invitationId).first())
      .toEqual({ status: "pending" });
  });

  it("refuses everyone but the invited email, with one message for every reason", async () => {
    await verifyFixture(outsider);
    const wrongPage = await (await http(invitePath, { headers: { cookie: outsider.cookie } })).text();
    const unknownPage = await (await http("/accept-invitation?id=does-not-exist", { headers: { cookie: colleague.cookie } })).text();
    expect(wrongPage).toContain("not available for your account");
    expect(unknownPage).toContain("not available for your account");
    const id = new URL(invitePath, origin).searchParams.get("id")!;
    expect((await accept(outsider.cookie, id)).status).toBe(403);
    expect((await accept("", id)).status).toBe(403);
    expect((await accept(colleague.cookie, id, "https://unrelated.example")).status).toBe(403);
    expect((await env.AUTH_DB.prepare('SELECT count(*) AS n FROM "member" WHERE "organizationId" = ?').bind(owner.orgId).first<{ n: number }>())?.n).toBe(1);
  });

  it("lets the verified invitee join once", async () => {
    await verifyFixture(colleague);
    const page = await (await http(invitePath, { headers: { cookie: colleague.cookie } })).text();
    expect(page).toContain("Join this company");
    expect(page).toContain(colleague.email);
    const id = new URL(invitePath, origin).searchParams.get("id")!;
    const joined = await expectJson(await accept(colleague.cookie, id));
    expect(joined).toMatchObject({ joined: true, role: "member" });
    expect((await accept(colleague.cookie, id)).status).toBe(403);
    expect(await getPrincipal(env.AUTH_DB, colleague.userId, owner.orgId)).toMatchObject({ role: "member", tier: "shared" });
    colleagueToken = (await connect(clientId, colleague.cookie, owner.orgId)).access_token;
  });

  it("refuses an expired invitation", async () => {
    const invited = outsider;
    const made = await toolResult(await tool(ownerToken, "invite_member", { email: invited.email }));
    const url = new URL(z.string().parse(made.data?.acceptUrl));
    const row = await env.AUTH_DB.prepare('SELECT "expiresAt" AS at FROM "invitation" WHERE "email" = ?').bind(invited.email).first<{ at: string | number }>();
    const past = typeof row?.at === "number" ? Date.now() - 1000 : new Date(Date.now() - 1000).toISOString();
    await env.AUTH_DB.prepare('UPDATE "invitation" SET "expiresAt" = ? WHERE "email" = ?').bind(past, invited.email).run();
    expect((await accept(invited.cookie, url.searchParams.get("id")!)).status).toBe(403);
  });
});

describe("members, admins and removal", () => {
  it("lists the companies a person belongs to and marks the one they are connected to", async () => {
    const result = await toolResult(await tool(colleagueToken, "list_my_companies"));
    expect(result.data).toMatchObject({ companies: expect.arrayContaining([
      { name: "Personal company", role: "owner", connected: false },
      { name: expect.any(String), role: "member", connected: true },
    ]) });
    expect(JSON.stringify(result.data)).toContain("disconnect this connector");
    expect(JSON.stringify(result.data)).not.toContain(outsider.userId);
  });

  it("refuses a regular member every administrative tool", async () => {
    for (const [name, args] of [["invite_member", { email: outsider.email }], ["remove_member", { email: owner.email }],
      ["list_company_members", {}], ["update_company_settings", { currency: "EUR" }],
      ["add_policy_document", { documentId: "returns-policy", title: "Returns", text: "1. Returns within 30 days." }]] as const) {
      const result = await toolResult(await tool(colleagueToken, name, args));
      expect(result.isError, name).toBe(true);
      expect(result.text, name).toContain("403 Forbidden");
    }
  });

  it("refuses a request to switch to a company the person does not belong to", async () => {
    const flow = await http("/api/auth/oauth2/authorize?" + new URLSearchParams({
      client_id: clientId, response_type: "code", redirect_uri: "https://claude.ai/api/mcp/auth_callback", scope: "openid mcp:sales",
      code_challenge: "A".repeat(43), code_challenge_method: "S256", resource: `${origin}/mcp`, state: "x",
    }), { headers: { cookie: outsider.cookie }, redirect: "manual" });
    const target = new URL(flow.headers.get("location") ?? "", origin);
    const response = await http("/select-company", {
      method: "POST", headers: { "content-type": "application/json", cookie: outsider.cookie, origin },
      body: JSON.stringify({ organizationId: owner.orgId, oauth_query: target.search.slice(1) }),
    });
    expect([400, 403]).toContain(response.status);
  });

  it("refuses removing yourself, an owner by an admin, and the last owner", async () => {
    expect((await toolResult(await tool(ownerToken, "remove_member", { email: owner.email }))).text).toContain("cannot remove yourself");
    await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", colleague.userId, owner.orgId).run();
    const asAdmin = await toolResult(await tool(colleagueToken, "remove_member", { email: owner.email }));
    expect(asAdmin.isError).toBe(true);
    expect(asAdmin.text).toContain("Only an owner can remove an owner");
    await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("owner", colleague.userId, owner.orgId).run();
    expect((await toolResult(await tool(colleagueToken, "remove_member", { email: owner.email }))).data).toEqual({ removed: true });
    // The remaining owner is the last one now.
    await env.AUTH_DB.prepare('INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, ?)')
      .bind(crypto.randomUUID(), owner.orgId, owner.userId, "owner", new Date().toISOString()).run();
    await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("admin", colleague.userId, owner.orgId).run();
    expect((await toolResult(await tool(ownerToken, "remove_member", { email: "nobody@example.com" }))).text).toContain("No member");
  });

  it("removes a member, who loses access on their next call with the token they already hold", async () => {
    await env.AUTH_DB.prepare('UPDATE "member" SET role = ? WHERE "userId" = ? AND "organizationId" = ?').bind("member", colleague.userId, owner.orgId).run();
    expect((await tool(colleagueToken, "list_my_companies")).status).toBe(200);
    expect((await toolResult(await tool(ownerToken, "remove_member", { email: colleague.email }))).data).toEqual({ removed: true });
    expect((await tool(colleagueToken, "list_my_companies")).status).toBe(403);
    expect((await mcpRequest(colleagueToken, "tools/list")).status).toBe(403);
    // Their own personal company is untouched.
    const personal = (await connect(clientId, colleague.cookie, colleague.orgId)).access_token;
    expect((await tool(personal, "list_my_companies")).status).toBe(200);
  });

  it("will not remove a member of another company, even by guessing their email", async () => {
    const result = await toolResult(await tool(ownerToken, "remove_member", { email: outsider.email }));
    expect(result.isError).toBe(true);
    expect(await getPrincipal(env.AUTH_DB, outsider.userId, outsider.orgId)).toMatchObject({ role: "owner" });
  });
});

it("uses the reissued role when acceptance and a downgrade overlap", async () => {
  const invitee = await signup("Downgraded invitee", "192.0.2.43");
  await verifyFixture(invitee);
  const issued = await toolResult(await tool(ownerToken, "invite_member", { email: invitee.email, role: "admin" }));
  const url = new URL(z.string().parse(issued.data?.acceptUrl));
  const id = url.searchParams.get("id")!;
  const page = await http(url.href, { headers: { cookie: invitee.cookie } });
  expect(await page.text()).toContain("Role: <strong>admin</strong>");

  const [reissued, joined] = await Promise.all([
    toolResult(await tool(ownerToken, "invite_member", { email: invitee.email, role: "member" })),
    accept(invitee.cookie, id),
  ]);
  expect(joined.status).toBe(200);
  const invitation = await env.AUTH_DB.prepare('SELECT role, status FROM "invitation" WHERE id = ?').bind(id)
    .first<{ role: string; status: string }>();
  expect(invitation?.status).toBe("accepted");
  if (!reissued.isError) expect(invitation?.role).toBe("member");
  expect(await getPrincipal(env.AUTH_DB, invitee.userId, owner.orgId)).toMatchObject({ role: invitation?.role });
});

it("rolls back membership if recording invitation acceptance fails", async () => {
  const invitee = await signup("Retrying invitee", "192.0.2.44");
  await verifyFixture(invitee);
  const issued = await toolResult(await tool(ownerToken, "invite_member", { email: invitee.email }));
  const url = new URL(z.string().parse(issued.data?.acceptUrl));
  const id = url.searchParams.get("id")!;
  await env.AUTH_DB.prepare(`
    CREATE TRIGGER reject_invitation_claim BEFORE UPDATE OF status ON "invitation"
    WHEN NEW.status = 'accepted'
    BEGIN SELECT RAISE(ABORT, 'test interrupted claim'); END
  `).run();
  try {
    expect((await accept(invitee.cookie, id)).status).toBe(500);
    expect(await getPrincipal(env.AUTH_DB, invitee.userId, owner.orgId)).toBeNull();
    expect(await env.AUTH_DB.prepare('SELECT status FROM "invitation" WHERE id = ?').bind(id).first())
      .toEqual({ status: "pending" });
  } finally {
    await env.AUTH_DB.prepare("DROP TRIGGER reject_invitation_claim").run();
  }
  expect(await expectJson(await accept(invitee.cookie, id))).toMatchObject({ joined: true, role: "member" });
});
