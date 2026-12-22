import { organization } from "@paylix/db/schema";
import type { BetterAuthPlugin } from "better-auth";
import { createAuthMiddleware, getSessionFromCtx } from "better-auth/api";
import { eq } from "drizzle-orm";
import { appUrl, mailIsSetUp, sendAccountMail } from "./account-mail";
import { recordAudit } from "./audit";
import { CLIENT_IP_HEADER } from "./client-ip";
import { db } from "./db";
import { getDashboardLivemode } from "./request-mode";

/** What the audit log says when one of these succeeded. */
const EVENTS: Record<string, [action: string, resourceType: string]> = {
  "/sign-in/email": ["user.signed_in", "user"],
  "/two-factor/verify-backup-code": ["user.signed_in", "user"],
  "/two-factor/verify-totp": ["user.signed_in", "user"],
  "/two-factor/disable": ["user.two_factor_disabled", "user"],
  "/change-password": ["user.password_changed", "user"],
  "/organization/create": ["team.created", "team"],
  "/organization/update": ["team.updated", "team"],
  "/organization/invite-member": ["team.member_invited", "invitation"],
  "/organization/cancel-invitation": ["team.invitation_cancelled", "invitation"],
  "/organization/accept-invitation": ["team.member_joined", "member"],
  "/organization/update-member-role": ["team.role_changed", "member"],
  "/organization/remove-member": ["team.member_removed", "member"],
  "/organization/leave": ["team.member_left", "member"],
};

interface Subject {
  id?: string;
  organizationId?: string;
  email?: string;
  role?: string;
  name?: string;
  user?: { email?: string };
}

/**
 * Runs after the login library did its work: writes the audit log and mails
 * invitations. It must be the last plugin: only then is a sign-in that still
 * waits for its second step known to be unfinished.
 */
export const accountEvents = {
  id: "account-events",
  hooks: {
    after: [
      {
        matcher: (ctx) => Boolean(ctx.path && ctx.path in EVENTS),
        handler: createAuthMiddleware(async (ctx) => {
          const returned = ctx.context.returned as Record<string, unknown> | Error | null | undefined;
          if (!returned || returned instanceof Error) return;

          const [event, resourceType] = EVENTS[ctx.path];
          let action = event;
          const created = ctx.context.newSession;
          // The same address confirms the setup when somebody is signed in already.
          const session = created ?? (await getSessionFromCtx(ctx));
          if (!session) return;
          if (action === "user.signed_in" && ctx.path !== "/sign-in/email") {
            const before = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              ctx.context.secret,
            );
            if (before) action = "user.two_factor_enabled";
          }

          const subject = ((returned.invitation && returned.member) ||
            returned.invitation ||
            returned.member ||
            returned) as Subject;
          const isTeam = resourceType === "team";
          const organizationId =
            (isTeam ? subject.id : subject.organizationId) ??
            (session.session as { activeOrganizationId?: string | null }).activeOrganizationId;
          if (!organizationId) return;

          await recordAudit({
            organizationId,
            userId: session.user.id,
            action,
            resourceType,
            // The id of an invitation is its link, and members read this log.
            resourceId:
              resourceType === "invitation" ? null : resourceType === "user" ? session.user.id : subject.id,
            details:
              resourceType === "user"
                ? {}
                : { email: subject.email ?? subject.user?.email, role: subject.role, name: subject.name },
            ipAddress: ctx.headers?.get(CLIENT_IP_HEADER) ?? null,
            livemode: await getDashboardLivemode(),
          });

          if (ctx.path !== "/organization/invite-member") return;
          return ctx.json({
            ...returned,
            mailSent: await mailInvitation(subject as InvitationRow, session.user),
          });
        }),
      },
    ],
  },
} satisfies BetterAuthPlugin;

interface InvitationRow {
  id: string;
  email: string;
  organizationId: string;
  expiresAt: Date | string;
}

/** The answer tells the inviter whether it went out, so they can send the link themselves. */
async function mailInvitation(
  invitation: InvitationRow,
  inviter: { name: string; email: string },
): Promise<boolean> {
  if (!mailIsSetUp()) return false;
  const [team] = await db
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, invitation.organizationId));
  const until = new Date(invitation.expiresAt).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
  return sendAccountMail(invitation.email, {
    heading: `You've been invited to join ${team?.name ?? "a team"} on Paylix`,
    text: `${inviter.name || inviter.email} (${inviter.email}) invited you to join the team ${team?.name ?? ""} on Paylix.`,
    button: "Accept invitation",
    url: appUrl(`/invite/${invitation.id}`),
    note: `This invitation expires on ${until}. If you did not expect it, you can ignore this mail.`,
  });
}
