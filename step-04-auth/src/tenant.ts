import { z } from "zod";

const role = z.enum(["owner", "admin", "member"]);

export const principalSchema = z.object({
  userId: z.string().min(1),
  orgId: z.string().min(1),
  role,
});

export type Principal = z.infer<typeof principalSchema>;

export async function getPrincipal(
  db: D1Database,
  userId: string,
  orgId: string,
): Promise<Principal | null> {
  const membership = await db.withSession("first-primary").prepare(
    'SELECT "role" FROM "member" WHERE "userId" = ? AND "organizationId" = ?',
  ).bind(userId, orgId).first<{ role: string }>();
  if (!membership) return null;

  const parsed = principalSchema.safeParse({ userId, orgId, role: membership.role });
  return parsed.success ? parsed.data : null;
}

export function notePrefix({ orgId, userId }: Principal) {
  return `org:${encodeURIComponent(orgId)}:user:${encodeURIComponent(userId)}:note:`;
}

export function registerCompanyMembers(
  server: import("@modelcontextprotocol/server").McpServer,
  db: D1Database,
  principal: Principal,
) {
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
    annotations: {
      title: "List company members",
      readOnlyHint: true,
      destructiveHint: false,
      openWorldHint: false,
    },
  }, async ({ limit, cursor }) => {
    if (principal.role === "member") return {
      isError: true,
      content: [{ type: "text", text: "403 Forbidden. Only a company owner or admin can list members." }],
    };

    const { results } = await db.withSession("first-primary").prepare(`
      SELECT m.id, u.name, m.role
      FROM "member" m JOIN "user" u ON u.id = m.userId
      WHERE m.organizationId = ? AND m.id > ?
      ORDER BY m.id LIMIT ?
    `).bind(principal.orgId, cursor ?? "", limit + 1).all<{
      id: string; name: string; role: string;
    }>();
    const page = results.slice(0, limit);
    const members = page.map(({ name, role }) => ({ name, role }));
    const result = {
      members,
      nextCursor: results.length > limit ? page.at(-1)!.id : null,
    };
    return {
      structuredContent: result,
      content: [
        { type: "text", text: `${members.length} company members on this page.` },
        { type: "text", text: JSON.stringify(result) },
      ],
    };
  });
}
