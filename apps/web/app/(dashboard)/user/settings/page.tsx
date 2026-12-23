import { eq } from "drizzle-orm";
import { user as users } from "@paylix/db/schema";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { FormRow, FormSection, PageHeader, PageShell } from "@/components/paykit";
import { ConfirmAddressNotice } from "@/components/settings/confirm-address-notice";
import { DeleteAccount } from "@/components/settings/delete-account";
import { NameForm, SignOutButton } from "@/components/settings/profile-form";
import { PasswordSection, TwoStepSection } from "@/components/settings/security-section";
import { mailIsSetUp } from "@/lib/account-mail";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";

export default async function UserSettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  // The login library adds it when the link in a mail does not work.
  const { error } = await searchParams;
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) redirect("/login");
  // Fresh from the table: the session may carry what was true when it began.
  const [user] = await db
    .select({
      name: users.name,
      email: users.email,
      emailVerified: users.emailVerified,
      twoFactorEnabled: users.twoFactorEnabled,
    })
    .from(users)
    .where(eq(users.id, session.user.id));
  if (!user) redirect("/login");

  return (
    <PageShell>
      <PageHeader title="Account Settings" description="Manage your personal account." />
      {mailIsSetUp() && !user.emailVerified && (
        <ConfirmAddressNotice
          email={user.email}
          reason={
            error
              ? "The link in our mail is too old. Have a new one sent to confirm your email address."
              : "Your email address is not confirmed yet. You need that to invite people, to join teams and for two-step login."
          }
        />
      )}
      <div className="space-y-6">
        <NameForm name={user.name} email={user.email} />
        <PasswordSection />
        <TwoStepSection enabled={Boolean(user.twoFactorEnabled)} />
        <FormSection title="Account" description="Sign out here, or delete your account.">
          <FormRow label="Sign out">
            <SignOutButton />
          </FormRow>
          <FormRow
            label="Delete account"
            htmlFor="delete-account"
            description="Type your email address to confirm."
          >
            <DeleteAccount email={user.email} />
          </FormRow>
        </FormSection>
      </div>
    </PageShell>
  );
}
