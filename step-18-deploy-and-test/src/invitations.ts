import { z } from "zod";
import type { Auth } from "./auth";

// The admin shares the invitation link. A verified account email supplies
// the mailbox ownership check because this Worker does not send email.
//
// Accepting is ONE atomic database step (a D1 batch is a transaction): it checks that the invitation is still
// pending and unexpired, that the signed-in account's email is verified and is the invited address, adds the
// membership with the role the invitation has at that moment, and marks the invitation accepted. Either all of
// that happens or none of it does, so there is no moment where an invitation is used up but nobody joined, and a
// role changed by an admin a second earlier is the role the new member gets. The raw Better Auth invitation
// endpoints are not reachable over HTTP (auth-routes.ts), so this is the only way in.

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

/**
 * The acceptance itself, as two statements in one D1 batch. The first adds the member only if every condition holds
 * (it selects from the invitation and the user, so the role and the verification are read in the same transaction as
 * the write). The second marks the invitation accepted only if that member row now exists. A unique index on
 * (userId, organizationId) makes a second acceptance by the same person fail, and rolls the batch back.
 */
export async function acceptOpenInvitation(db: D1Database, input: { invitationId: string; userId: string; now?: Date }) {
  const now = (input.now ?? new Date()).toISOString();
  const memberId = crypto.randomUUID();
  let results: D1Result<{ organizationId: string; role: string }>[];
  try {
    results = await db.batch<{ organizationId: string; role: string }>([
      db.prepare(`
        INSERT INTO "member" ("id", "organizationId", "userId", "role", "createdAt")
        SELECT ?, i."organizationId", u."id", CASE i."role" WHEN 'admin' THEN 'admin' ELSE 'member' END, ?
        FROM "invitation" i JOIN "user" u ON u."id" = ?
        WHERE i."id" = ? AND i."status" = 'pending' AND i."expiresAt" > ?
          AND lower(i."email") = lower(u."email") AND u."emailVerified" = 1
        RETURNING "organizationId", "role"
      `).bind(memberId, now, input.userId, input.invitationId, now),
      db.prepare(`
        UPDATE "invitation" SET "status" = 'accepted'
        WHERE "id" = ? AND "status" = 'pending' AND EXISTS (SELECT 1 FROM "member" WHERE "id" = ?)
      `).bind(input.invitationId, memberId),
    ]);
  } catch {
    // Already a member (the unique index), or the database refused: nothing was written.
    return null;
  }
  const joined = results[0]?.results[0];
  if (!joined || results[1]?.meta.changes !== 1) return null;
  return { organizationId: joined.organizationId, role: joined.role === "admin" ? "admin" as const : "member" as const };
}

export async function acceptInvitation(auth: Auth, db: D1Database, request: Request) {
  const parsed = acceptInput.safeParse(await request.json().catch(() => null));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!parsed.success || !session) return Response.json({ message: refusal }, { status: 403 });

  const joined = await acceptOpenInvitation(db, { invitationId: parsed.data.invitationId, userId: session.user.id });
  if (!joined) return Response.json({ message: refusal }, { status: 403 });

  const company = await db.withSession("first-primary").prepare('SELECT "name" FROM "organization" WHERE "id" = ?')
    .bind(joined.organizationId).first<{ name: string }>();
  return Response.json({ joined: true, company: company?.name ?? "your company", role: joined.role }, { headers: { "Cache-Control": "no-store" } });
}
