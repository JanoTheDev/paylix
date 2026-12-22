import { NextResponse } from "next/server";
import { and, asc, eq } from "drizzle-orm";
import { invitationWorks, isFresh, notForOwners } from "@/lib/account-rules";
import { appUrl, mailIsSetUp } from "@/lib/account-mail";
import { db } from "@/lib/db";
import { member, invitation, user, organization as orgTable } from "@paylix/db/schema";
import { hasRole, resolveActiveOrg } from "@/lib/require-active-org";

export async function GET() {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { organizationId: orgId, userId, role, session } = ctx;
  // The id of an invitation is its link: only who may invite can see it.
  const mayInvite = hasRole(ctx);
  // Without mail nobody checks the address: with the link of an admin's invitation
  // a stolen session could make itself an admin.
  const showsLink = (invited: string | null) =>
    invited === "member" || mailIsSetUp() || isFresh(session.session);

  const [members, pending, [org]] = await Promise.all([
    db
      .select({
        memberId: member.id,
        role: member.role,
        joinedAt: member.createdAt,
        userId: user.id,
        name: user.name,
        email: user.email,
      })
      .from(member)
      .leftJoin(user, eq(member.userId, user.id))
      .where(eq(member.organizationId, orgId))
      .orderBy(asc(member.createdAt)),
    db
      .select({
        id: invitation.id,
        email: invitation.email,
        role: invitation.role,
        status: invitation.status,
        expiresAt: invitation.expiresAt,
      })
      .from(invitation)
      .where(
        and(
          eq(invitation.organizationId, orgId),
          invitationWorks(),
          role === "owner" ? undefined : notForOwners(),
        ),
      ),
    db.select().from(orgTable).where(eq(orgTable.id, orgId)),
  ]);

  return NextResponse.json({
    members: members.map((m) => ({
      ...m,
      joinedAt: m.joinedAt instanceof Date ? m.joinedAt.toISOString() : m.joinedAt,
    })),
    pending: (mayInvite ? pending : []).map((p) => ({
      ...p,
      ...(showsLink(p.role) ? { link: appUrl(`/invite/${p.id}`) } : { id: null, link: null }),
      expiresAt: p.expiresAt instanceof Date ? p.expiresAt.toISOString() : p.expiresAt,
    })),
    currentUserId: userId,
    role,
    isOwner: role === "owner",
    mailIsSetUp: mailIsSetUp(),
    // They have to confirm this address before they can invite.
    addressToConfirm: mailIsSetUp() && !session.user.emailVerified ? session.user.email : null,
    org: org ?? null,
  });
}
