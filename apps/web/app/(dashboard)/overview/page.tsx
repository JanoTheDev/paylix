import { payments } from "@paylix/db/schema";
import { desc, sql } from "drizzle-orm";
import { FinishSetupBanner } from "@/components/finish-setup-banner";
import { OnboardingWizard } from "@/components/onboarding/onboarding-wizard";
import { churn, revenueByDay, subscriptionsByDay, totals } from "@/lib/analytics";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";
import OverviewView from "./overview-view";

export default async function OverviewPage() {
  const { organizationId, livemode } = await getActiveOrgOrRedirect();
  const ctx = { organizationId, livemode };

  const [setup] = await db.execute<Record<"product" | "wallet" | "profile", boolean>>(sql`
    select
      exists (select 1 from products
        where organization_id = ${organizationId} and livemode = ${livemode} and not is_internal) as product,
      exists (select 1 from merchant_payout_wallets where organization_id = ${organizationId}) as wallet,
      exists (select 1 from merchant_profiles
        where organization_id = ${organizationId} and trim(legal_name) <> '' and trim(support_email) <> '') as profile`);
  if (!setup.product) return <OnboardingWizard />;

  const [sums, lost, revenue, subscriptions, recentPayments] = await Promise.all([
    totals(ctx),
    churn(ctx, 30),
    revenueByDay(ctx, 30),
    subscriptionsByDay(ctx, 30),
    db
      .select({
        id: payments.id,
        amount: payments.amount,
        status: payments.status,
        txHash: payments.txHash,
        token: payments.token,
        networkKey: payments.chain,
        createdAt: payments.createdAt,
      })
      .from(payments)
      .where(orgScope(payments, ctx))
      .orderBy(desc(payments.createdAt), desc(payments.id))
      .limit(10),
  ]);

  return (
    <>
      {!(setup.profile && setup.wallet) && (
        <FinishSetupBanner
          nextHref={setup.profile ? "/onboarding/wallet" : "/onboarding/profile"}
          nextLabel={
            setup.profile
              ? "Add a payout wallet to get paid."
              : "Add your legal name and a support email. Without both, invoices are made but not mailed."
          }
        />
      )}
      <OverviewView
        totals={sums}
        churn={lost}
        revenue={revenue}
        subscriptions={subscriptions}
        recentPayments={recentPayments}
      />
    </>
  );
}
