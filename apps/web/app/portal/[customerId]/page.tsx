import { customers } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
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
}

export default async function PortalPage({ params }: PortalPageProps) {
  const { customerId } = await params;
  if (!isUuid(customerId)) redirect("/portal");

  const cookie = (await cookies()).get(portalCookieName(customerId))?.value;
  if (!cookie || !verifyPortalToken(cookie, customerId)) return <SignIn customerId={customerId} canMail={mailIsSetUp()} />;
  const [customer] = await db.select().from(customers).where(eq(customers.id, customerId));
  if (!customer) return <SignIn customerId={customerId} canMail={mailIsSetUp()} />;
  // No loading screen: React keeps one up for 0.3 s, longer than the queries take.
  return <PortalClient portal={await loadPortal(customer)} />;
}
