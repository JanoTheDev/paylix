import { customers } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { LoadingState } from "@/components/paykit/feedback";
import { PageShell } from "@/components/paykit/page-shell";
import { mailIsSetUp } from "@/lib/account-mail";
import { db } from "@/lib/db";
import { portalCookieName } from "@/lib/portal-auth";
import { verifyPortalToken } from "@/lib/portal-tokens";
import { isUuid } from "@/app/api/_shared/pagination";
import { SignIn } from "../sign-in";
import { loadPortal } from "./load-portal";
import { PortalClient } from "./portal-client";

export const metadata: Metadata = {
  title: "Your subscriptions",
  robots: { index: false },
  // The first address holds the sign-in token.
  referrer: "no-referrer",
};

interface PortalPageProps {
  params: Promise<{ customerId: string }>;
  searchParams: Promise<{ token?: string | string[] }>;
}

export default async function PortalPage({ params, searchParams }: PortalPageProps) {
  const { customerId } = await params;
  const { token } = await searchParams;
  if (!isUuid(customerId)) redirect("/portal");
  // Before anything is sent, so that it is a real redirect. A loading.tsx would
  // send the page first: the loading screen is the fallback below instead.
  if (typeof token === "string") {
    redirect(`/api/portal/session?${new URLSearchParams({ customerId, token })}`);
  }

  const cookie = (await cookies()).get(portalCookieName(customerId))?.value;
  if (!cookie || !verifyPortalToken(cookie, customerId)) return <SignIn customerId={customerId} canMail={mailIsSetUp()} />;
  return (
    <Suspense
      fallback={
        <PageShell size="sm">
          <LoadingState variant="detail" />
          <LoadingState variant="table" />
        </PageShell>
      }
    >
      <PortalContent customerId={customerId} />
    </Suspense>
  );
}

async function PortalContent({ customerId }: { customerId: string }) {
  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!customer) return <SignIn customerId={customerId} canMail={mailIsSetUp()} />;
  return <PortalClient portal={await loadPortal(customer)} />;
}
