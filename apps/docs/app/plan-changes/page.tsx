import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Change plan or wallet" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Change plan or wallet"
        description="What a customer signed cannot be changed for them. So they sign a new subscription, and it takes over when the paid period ends."
      />
      <SectionHeading>Another plan</SectionHeading>
      <Sample file="api/subscriptions.ts#changeSubscriptionPlan" />
      <SectionHeading>Another wallet</SectionHeading>
      <Sample file="api/subscriptions.ts#updateSubscriptionWallet" />
      <SectionHeading>What happens</SectionHeading>
      <List
        ordered
        items={[
          "You get a `checkoutUrl`. Until the customer signs there, nothing changes and renewals go on.",
          "They sign the new subscription. It starts at the next period, so no period is paid twice and nothing is paid now.",
          "The old subscription is cancelled on chain in the same step.",
          "You get `subscription.changed` with the new `subscriptionId` and the `previousSubscriptionId`. Move your own record to the new id.",
        ]}
      />
      <P>Customers can start both from the [portal](/customer-portal) as well.</P>
      <Callout title="No amounts for part of a period">
        Paylix does not compute a difference between plans. For an upgrade that should start today, cancel the old
        subscription, refund what you want to give back, and let the customer check out again.
      </Callout>
    </>
  );
}
