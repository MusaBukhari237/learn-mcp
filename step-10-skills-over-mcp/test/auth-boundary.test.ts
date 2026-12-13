import { env } from "cloudflare:workers";
import { expect, it, vi } from "vitest";
import { authPost, http, signup } from "./auth-client";

it("keeps browser company administration behind the application tools", async () => {
  const owner = await signup("Roster owner");
  const member = await signup("Roster member");
  const outsider = await signup("Roster outsider");
  await env.AUTH_DB.prepare(
    'INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt") VALUES (?, ?, ?, ?, ?)',
  ).bind(crypto.randomUUID(), owner.orgId, member.userId, "member", new Date().toISOString()).run();

  for (const account of [member, owner]) {
    const headers = { cookie: account.cookie };
    const response = await http("/api/auth/organization/list-members?organizationId=" + owner.orgId, { headers });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  }

  const headers = { cookie: outsider.cookie };
  const existing = await http("/api/auth/organization/get-full-organization?organizationId=" + owner.orgId, { headers });
  const missing = await http("/api/auth/organization/get-full-organization?organizationId=missing-company", { headers });
  expect(existing.status).toBe(404);
  expect(missing.status).toBe(existing.status);
  expect(await existing.text()).toBe(await missing.text());
});

it("does not accept a matching unverified email through the raw invitation endpoint", async () => {
  const owner = await signup("Invitation owner", "192.0.2.41");
  const invitee = await signup("Unverified invitee", "192.0.2.42");
  const recipient = await env.AUTH_DB.prepare('SELECT email, "emailVerified" FROM "user" WHERE id = ?')
    .bind(invitee.userId).first<{ email: string; emailVerified: number }>();
  expect(recipient?.emailVerified).toBe(0);
  const invitationId = crypto.randomUUID();
  await env.AUTH_DB.prepare(`INSERT INTO "invitation" (id, "organizationId", email, role, status,
    "expiresAt", "createdAt", "inviterId") VALUES (?, ?, ?, 'member', 'pending', ?, ?, ?)`)
    .bind(invitationId, owner.orgId, recipient!.email, new Date(Date.now() + 60_000).toISOString(),
      new Date().toISOString(), owner.userId).run();

  const response = await authPost("/organization/accept-invitation", { invitationId }, invitee.cookie);
  expect(response.status).toBe(404);
  expect(await env.AUTH_DB.prepare('SELECT role FROM "member" WHERE "organizationId" = ? AND "userId" = ?')
    .bind(owner.orgId, invitee.userId).first()).toBeNull();
  expect(await env.AUTH_DB.prepare('SELECT status FROM "invitation" WHERE id = ?').bind(invitationId).first())
    .toEqual({ status: "pending" });
});

it.each(["backchannel_logout_uri", "jwks_uri"])("rejects outbound %s in dynamic registration", async (field) => {
  const outbound = vi.spyOn(globalThis, "fetch");
  try {
    const response = await authPost("/oauth2/register", {
      client_name: "Unsupported outbound metadata",
      redirect_uris: ["https://claude.ai/api/mcp/auth_callback"],
      token_endpoint_auth_method: "none",
      [field]: "https://unapproved.example/oauth",
    });
    expect(response.status).toBe(400);
    expect(await response.text()).toContain("outbound HTTP");
    const found = await env.AUTH_DB.prepare('SELECT id FROM "oauthClient" WHERE name = ?').bind("Unsupported outbound metadata").first();
    expect(found).toBeNull();
    expect(outbound).not.toHaveBeenCalled();
  } finally {
    outbound.mockRestore();
  }
});
