import { z } from "zod";
import type { Auth } from "./auth";

// Accepting an invitation happens in the browser, on a page of this server, by a signed-in
// user. The server sends no email, so the invitation link itself is the secret the invitee
// received from the admin, and the signed-in account's email must match the invited one.
// Limit: account emails are not verified (nothing is mailed), so the match is not proof
// of mailbox ownership; the single-use, 48-hour link is what carries that trust.

export const acceptInput = z.strictObject({ invitationId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/) });
export const refusal = "This invitation is not available for your account. It may have expired, been used, or been sent to another email address.";

interface Invitation { id: string; organizationId: string; email: string; role: string | null; status: string; expiresAt: Date }

export async function findOpenInvitation(auth: Auth, invitationId: string, userEmail: string) {
  const { adapter } = await auth.$context;
  const invitation = await adapter.findOne<Invitation>({ model: "invitation", where: [{ field: "id", value: invitationId }] });
  if (!invitation || invitation.status !== "pending" || new Date(invitation.expiresAt) <= new Date()) return null;
  if (invitation.email.toLowerCase() !== userEmail.toLowerCase()) return null;
  const company = await adapter.findOne<{ name: string }>({ model: "organization", where: [{ field: "id", value: invitation.organizationId }] });
  return company ? { invitation, companyName: company.name } : null;
}

export async function acceptInvitation(auth: Auth, request: Request) {
  const parsed = acceptInput.safeParse(await request.json().catch(() => null));
  const session = await auth.api.getSession({ headers: request.headers });
  if (!parsed.success || !session) return Response.json({ message: refusal }, { status: 403 });
  const open = await findOpenInvitation(auth, parsed.data.invitationId, session.user.email);
  if (!open) return Response.json({ message: refusal }, { status: 403 });

  const { adapter } = await auth.$context;
  // Single use: only one request can move the invitation from pending to accepted.
  const claimed = await adapter.update<Invitation>({
    model: "invitation",
    where: [{ field: "id", value: open.invitation.id }, { field: "status", value: "pending" }],
    update: { status: "accepted" },
  });
  if (!claimed) return Response.json({ message: refusal }, { status: 403 });
  const role = open.invitation.role === "admin" ? "admin" : "member";
  try {
    await adapter.create({
      model: "member",
      data: { organizationId: open.invitation.organizationId, userId: session.user.id, role, createdAt: new Date() },
    });
  } catch {
    // Already a member (the unique index) or a database error: give the invitation back.
    const members = await adapter.findOne({ model: "member", where: [
      { field: "organizationId", value: open.invitation.organizationId }, { field: "userId", value: session.user.id },
    ] });
    if (!members) {
      await adapter.update({ model: "invitation", where: [{ field: "id", value: open.invitation.id }], update: { status: "pending" } });
      return Response.json({ message: "Could not join the company. Try again." }, { status: 500 });
    }
  }
  return Response.json({ joined: true, company: open.companyName, role }, { headers: { "Cache-Control": "no-store" } });
}
