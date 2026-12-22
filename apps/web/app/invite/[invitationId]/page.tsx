import { organization, user } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AuthCard } from "@/components/auth-card";
import { mailIsSetUp } from "@/lib/account-mail";
import { openInvitation } from "@/lib/account-rules";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { ConfirmAddress, JoinTeam, SignOut } from "./invite-actions";

/** Only shows the invitation. Joining takes a click: links are opened by mail scanners too. */
export default async function InvitePage({
  params,
  searchParams,
}: {
  params: Promise<{ invitationId: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { invitationId } = await params;
  const session = await auth.api.getSession({ headers: await headers() });
  const invitation = await openInvitation(invitationId);

  if (!invitation) {
    return (
      <Frame>
        <AuthCard
          title="This invitation cannot be used"
          description="It was used already, cancelled or is too old. Ask the person who invited you for a new one."
        />
      </Frame>
    );
  }
  if (!session) {
    redirect(`/register?${new URLSearchParams({ invite: invitationId, email: invitation.email })}`);
  }

  if (session.user.email.toLowerCase() !== invitation.email.toLowerCase()) {
    return (
      <Frame>
        <AuthCard
          title="This invitation is for another account"
          description={`It is for ${invitation.email}, and you are signed in as ${session.user.email}.`}
        >
          <SignOut invitationId={invitationId} email={invitation.email} />
        </AuthCard>
      </Frame>
    );
  }

  const [[team], [inviter]] = await Promise.all([
    db
      .select({ name: organization.name })
      .from(organization)
      .where(eq(organization.id, invitation.organizationId)),
    db.select({ name: user.name }).from(user).where(eq(user.id, invitation.inviterId)),
  ]);
  const teamName = team?.name ?? "the team";

  if (mailIsSetUp() && !session.user.emailVerified) {
    return (
      <Frame>
        <AuthCard
          title="Confirm your address first"
          description={
            // The login library adds it when the link in the mail does not work.
            (await searchParams).error
              ? `The link in our mail to ${session.user.email} is too old. Have a new one sent to join ${teamName}.`
              : `To join ${teamName}, open the link in our mail to ${session.user.email}. No mail? Have a new one sent.`
          }
        >
          <ConfirmAddress email={session.user.email} invitationId={invitationId} />
        </AuthCard>
      </Frame>
    );
  }
  return (
    <Frame>
      <AuthCard
        title={`Join ${teamName}`}
        description={`${inviter?.name ?? "Somebody"} invited you as ${invitation.role === "admin" ? "an admin" : "a member"}. You are signed in as ${session.user.email}.`}
      >
        <JoinTeam invitationId={invitationId} />
      </AuthCard>
    </Frame>
  );
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-background p-4">
      <div className="w-full max-w-[400px]">{children}</div>
    </div>
  );
}
