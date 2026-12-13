import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import type { Auth } from "./auth";
import { canAdminister, type TenantContext } from "./tenant";
import { read, toolError, toolResult } from "./tool-result";

// Tools about the company itself: who is in it and who can join. They read and write the
// auth database (D1). Everything is scoped by the verified company in the tenant context.

export const invitationDays = 2;
const forbidden = (action: string) => toolError(`403 Forbidden. Only a company owner or admin can ${action}.`);
const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

export function registerCompanyTools(
  server: McpServer, ctx: TenantContext, db: D1Database, auth: () => Auth, origin: string,
) {
  const primary = () => db.withSession("first-primary");

  server.registerTool("list_company_members", {
    description: "List names and roles of members of your connected company. Company owners and admins only.",
    inputSchema: z.strictObject({
      limit: z.number().int().min(1).max(50).default(20).describe("Maximum members to return."),
      cursor: z.string().min(1).max(128).optional().describe("The nextCursor from the previous page."),
    }),
    outputSchema: z.object({
      members: z.array(z.object({ name: z.string(), role: z.string() })),
      nextCursor: z.string().nullable(),
    }),
    annotations: { title: "List company members", ...read },
  }, async ({ limit, cursor }) => {
    if (!canAdminister(ctx)) return forbidden("list members");
    const { results } = await primary().prepare(`
      SELECT m.id, u.name, m.role
      FROM "member" m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ? AND m.id > ?
      ORDER BY m.id LIMIT ?
    `).bind(ctx.orgId, cursor ?? "", limit + 1).all<{ id: string; name: string; role: string }>();
    const page = results.slice(0, limit);
    const members = page.map(({ name, role }) => ({ name, role }));
    return toolResult({ members, nextCursor: results.length > limit ? page.at(-1)!.id : null },
      `${members.length} company members on this page.`, { untrusted: ["members[].name"] });
  });

  server.registerTool("list_my_companies", {
    description: "List the companies you belong to and your role in each. This server speaks for one company per connection. To work in another company, disconnect and reconnect the connector and choose it.",
    inputSchema: z.strictObject({}),
    outputSchema: z.object({
      companies: z.array(z.object({ name: z.string(), role: z.string(), connected: z.boolean() })),
      howToSwitch: z.string(),
    }),
    annotations: { title: "List my companies", ...read },
  }, async () => {
    const { results } = await primary().prepare(`
      SELECT o.id, o.name, m.role FROM "member" m JOIN "organization" o ON o.id = m.organizationId
      WHERE m.userId = ? ORDER BY o.name, o.id LIMIT 50
    `).bind(ctx.userId).all<{ id: string; name: string; role: string }>();
    const companies = results.map(({ id, name, role }) => ({ name, role, connected: id === ctx.orgId }));
    return toolResult({
      companies,
      howToSwitch: "To work in another company, disconnect this connector and connect it again, then choose that company.",
    }, `You belong to ${companies.length} companies.`, { untrusted: ["companies[].name"] });
  });

  server.registerTool("invite_member", {
    description: "Invite a person to your connected company by email. Company owners and admins only. The server sends no email: give the returned link to the person yourself. They open it while signed in with the same email address.",
    inputSchema: z.strictObject({
      email: email.describe("The invitee's email address."),
      role: z.enum(["member", "admin"]).default("member").describe("Role in your company."),
    }),
    outputSchema: z.object({ email: z.string(), role: z.string(), expiresAt: z.string(), acceptUrl: z.string() }),
    annotations: { title: "Invite a member", readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
  }, async (input) => {
    if (!canAdminister(ctx)) return forbidden("invite members");
    const { adapter } = await auth().$context;
    const already = await primary().prepare(`
      SELECT 1 AS found FROM "member" m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ? AND lower(u.email) = ?
    `).bind(ctx.orgId, input.email).first();
    if (already) return toolError("That person is already a member of your company.");

    const pending = await adapter.findOne<{ id: string; role: string; expiresAt: Date }>({
      model: "invitation",
      where: [
        { field: "organizationId", value: ctx.orgId }, { field: "email", value: input.email },
        { field: "status", value: "pending" },
      ],
    });
    let invitation = pending && new Date(pending.expiresAt) > new Date() ? pending : null;
    if (invitation && invitation.role !== input.role) {
      // Only a row that is still pending may change. If the person accepted a moment ago, this changes nothing,
      // and the admin is told, instead of the role being rewritten behind a membership that already exists.
      const changed = await primary().prepare('UPDATE "invitation" SET "role" = ? WHERE "id" = ? AND "organizationId" = ? AND "status" = ?')
        .bind(input.role, invitation.id, ctx.orgId, "pending").run();
      if (changed.meta.changes !== 1) return toolError("That invitation was just accepted or withdrawn, so its role was not changed. Check the member list.");
      invitation = { ...invitation, role: input.role };
    }
    invitation ??= await adapter.create<Record<string, unknown>, { id: string; role: string; expiresAt: Date }>({
      model: "invitation",
      data: {
        organizationId: ctx.orgId, email: input.email, role: input.role, status: "pending", inviterId: ctx.userId,
        createdAt: new Date(), expiresAt: new Date(Date.now() + invitationDays * 86_400_000),
      },
    });
    if (!invitation) return toolError("Could not create the invitation. Try again.");
    const acceptUrl = new URL("/accept-invitation", origin);
    acceptUrl.searchParams.set("id", invitation.id);
    return toolResult({
      email: input.email, role: input.role, expiresAt: new Date(invitation.expiresAt).toISOString(), acceptUrl: acceptUrl.href,
    }, `Invitation ready for ${input.email}. Send them the link.`);
  });

  server.registerTool("remove_member", {
    description: "Remove a person from your connected company by email. Company owners and admins only. They lose access on their next call. You cannot remove yourself, the last owner, or (as an admin) an owner.",
    inputSchema: z.strictObject({ email: email.describe("The member's email address.") }),
    outputSchema: z.object({ removed: z.boolean() }),
    annotations: { title: "Remove a member", readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
  }, async (input) => {
    if (!canAdminister(ctx)) return forbidden("remove members");
    const target = await primary().prepare(`
      SELECT m.id AS memberId, m.userId AS userId, m.role AS role
      FROM "member" m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ? AND lower(u.email) = ?
    `).bind(ctx.orgId, input.email).first<{ memberId: string; userId: string; role: string }>();
    if (!target) return toolError("No member of your company has that email address.");
    if (target.userId === ctx.userId) return toolError("You cannot remove yourself. Ask another admin.");
    if (target.role === "owner" && ctx.role !== "owner") return toolError("403 Forbidden. Only an owner can remove an owner.");
    if (target.role === "owner") {
      const owners = await primary().prepare('SELECT count(*) AS n FROM "member" WHERE "organizationId" = ? AND "role" = ?')
        .bind(ctx.orgId, "owner").first<{ n: number }>();
      if ((owners?.n ?? 0) <= 1) return toolError("A company must keep at least one owner.");
    }
    const { adapter } = await auth().$context;
    await adapter.delete({ model: "member", where: [
      { field: "id", value: target.memberId }, { field: "organizationId", value: ctx.orgId },
    ] });
    return toolResult({ removed: true }, "Member removed. They lose access on their next call.");
  });
}
