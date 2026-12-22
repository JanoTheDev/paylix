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
          "You get a `checkoutUrl` that works for 24 hours. Until the customer signs there, nothing changes and renewals go on.",
          "They sign the new subscription. It starts at the next period, so no period is paid twice and nothing is paid now.",
          "The old subscription is cancelled on chain in the same step. The customer has paid for the old plan until `nextChargeDate` in the event: give them the new one from that day. Otherwise somebody can use an expensive plan for the price of a cheap one.",
          "You get `subscription.changed` with the new `subscriptionId` and the `previousSubscriptionId`. Move your own record to the new id.",
          "The old subscription also sends `subscription.cancelled`, with reason `replaced`. Do not end the customer's access on that one. It is not sent when the old one was still in its trial.",
          "Until its first charge the new subscription is `trialing`. Then you get `subscription.trial_converted` and `subscription.created`, or `subscription.trial_conversion_failed` when the wallet could not pay: end access on that one.",
        ]}
      />
      <P>
        Customers can start both from the [portal](/customer-portal) as well. After a failed renewal nothing is paid
        ahead, so the new subscription is charged at once. Then there is no `subscription.changed`: you get
        `subscription.created` for the new one, and `subscription.cancelled` with reason `replaced` for the old one.
      </P>
      <SectionHeading>When it is refused</SectionHeading>
      <List
        items={[
          "The subscription has ended, is a gift, or is paused. Resume a paused one first: `invalid_status`.",
          "It renews within ten minutes, or a charge is under way: `invalid_state`. Try again a little later.",
          "It runs in a token that is not signed with an [EIP-2612 permit](/supported-chains#how-buyers-sign), such as USDT or DAI: `not_supported`. Let it end with the period and have the customer subscribe again.",
        ]}
      />
      <Callout title="No amounts for part of a period">
        Paylix does not compute a difference between plans. For an upgrade that should start today, cancel the old
        subscription, refund what you want to give back, and let the customer check out again.
      </Callout>
    </>
  );
}
