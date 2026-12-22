import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { homeTeam } from "@/lib/account-rules";
import { auth } from "@/lib/auth";

/** The dashboard sends people here when their session has no team they belong to. */
export default async function Page() {
  const requestHeaders = await headers();
  const session = await auth.api.getSession({ headers: requestHeaders });
  if (!session) redirect("/login");

  // For example after being removed from one team while belonging to another.
  const organizationId = await homeTeam(session.user.id);
  if (!organizationId) redirect("/onboarding/team");
  await auth.api.setActiveOrganization({ headers: requestHeaders, body: { organizationId } });
  redirect("/overview");
}
