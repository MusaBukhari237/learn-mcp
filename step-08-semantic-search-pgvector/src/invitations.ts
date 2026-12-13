import { z } from "zod";
import type { Auth } from "./auth";

// The admin shares the invitation link. A verified account email supplies
// the mailbox ownership check because this Worker does not send email.

export const acceptInput = z.strictObject({ invitationId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/) });
export const refusal = "This invitation is not available for your account. Sign in with the verified email the invitation was sent to and ask your admin whether it is still open.";

interface Invitation { id: string; organizationId: string; email: string; role: string | null; status: string; expiresAt: Date }

export async function findOpenInvitation(
  auth: Auth,
  invitationId: string,
  user: { email: string; emailVerified: boolean },
) {
  if (!user.emailVerified) return null;
  const { adapter } = await auth.$context;
  const invitation = await adapter.findOne<Invitation>({ model: "invitation", where: [{ field: "id", value: invitationId }] });
  if (!invitation || invitation.status !== "pending" || new Date(invitation.expiresAt) <= new Date()) return null;
  if (invitation.email.toLowerCase() !== user.email.toLowerCase()) return null;
  const company = await adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: invitation.organizationId }] });
  return company ? { invitation, companyName: company.name } : null;
}

export async function acceptInvitation(db: D1Database, auth: Auth, request: Request) {
  const parsed = acceptInput.safeParse(await request.json().catch(() => null));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!parsed.success || !session) return Response.json({ message: refusal }, { status: 403 });

  const { invitationId } = parsed.data;
  const userId = session.user.id;
  const memberId = crypto.randomUUID();
  const now = new Date();
  const primary = db.withSession("first-primary");
  try {
    // The database reads the current invitation role and account email in the
    // transaction that grants membership. A failed claim rolls back the grant.
    const [membership, claimed] = await primary.batch<{ role: string; company?: string }>([
      primary.prepare(`
        INSERT INTO "member" (id, "organizationId", "userId", role, "createdAt")
        SELECT ?, i."organizationId", u.id, CASE WHEN i.role = 'admin' THEN 'admin' ELSE 'member' END, ?
        FROM "invitation" i JOIN "user" u ON u.id = ?
        WHERE i.id = ? AND i.status = 'pending' AND u."emailVerified" = 1 AND lower(i.email) = lower(u.email)
          AND CASE WHEN typeof(i."expiresAt") IN ('integer', 'real') THEN i."expiresAt" > ?
            ELSE julianday(i."expiresAt") > julianday(?) END
        ON CONFLICT ("userId", "organizationId") DO NOTHING
        RETURNING role
      `).bind(memberId, now.toISOString(), userId, invitationId, now.getTime(), now.toISOString()),
      primary.prepare(`
        UPDATE "invitation" SET status = 'accepted'
        WHERE id = ? AND EXISTS (SELECT 1 FROM "member" WHERE id = ? AND "userId" = ?)
        RETURNING (SELECT name FROM "organization" WHERE id = "invitation"."organizationId") AS company
      `).bind(invitationId, memberId, userId),
    ]);
    const role = membership.results[0]?.role;
    const company = claimed.results[0]?.company;
    if (role && company) {
      return Response.json({ joined: true, company, role }, { headers: { "Cache-Control": "no-store" } });
    }
  } catch {
    return Response.json({ message: "Could not join the company. Try again." }, { status: 500 });
  }
  return Response.json({ message: refusal }, { status: 403 });
}
