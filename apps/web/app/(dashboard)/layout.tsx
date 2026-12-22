import { asc, eq } from "drizzle-orm";
import { member, organization } from "@paylix/db/schema";
import { db } from "@/lib/db";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import { SERVED_MODES } from "@/lib/request-mode";
import { Sidebar } from "@/components/sidebar";
import { MobileNav } from "@/components/mobile-nav";
import { ModeBanner } from "@/components/mode-banner";
import { Workspace, WorkspacePage } from "@/components/workspace";

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const { organizationId, userId, role, livemode, session } =
    await getActiveOrgOrRedirect();
  const teams = await db
    .select({ id: organization.id, name: organization.name })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, userId))
    .orderBy(asc(organization.name), asc(organization.id));
  const mode = livemode ? "live" : "test";

  return (
    // The key drops all state of the old team and mode, whatever caused the change.
    <Workspace
      key={`${userId}:${organizationId}:${mode}`}
      mode={mode}
      canSwitchMode={SERVED_MODES.length > 1}
      teamId={organizationId}
      teams={teams}
      role={role}
      user={{ name: session.user.name, email: session.user.email }}
    >
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-sm focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <div className="min-h-screen bg-background">
        <Sidebar />
        <MobileNav />
        <div id="content" tabIndex={-1} className="min-h-screen outline-none lg:ml-60">
          <ModeBanner />
          <WorkspacePage>{children}</WorkspacePage>
        </div>
      </div>
    </Workspace>
  );
}
