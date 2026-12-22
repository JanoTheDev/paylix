import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, SubsectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Test mode and faucet" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Test mode and faucet"
        description="Try everything with money that is worth nothing: checkouts, renewals, refunds and webhooks work as they do live."
      />
      <SectionHeading>What is separate</SectionHeading>
      <P>
        Test data and live data never mix. Products, customers, payments, links, coupons, webhooks and keys belong to one
        of the two. The switch in the dashboard only changes what you see; nothing in the other mode stops.
      </P>
      <Callout title="One network per server">
        A server takes payments on one network. If its operator set a test network, live checkouts are refused with
        `network_unavailable`, and the other way round. For both, run two servers.
      </Callout>
      <SectionHeading>Get test money</SectionHeading>
      <P>
        The faucet makes test USDC. A wallet can use it once in 24 hours, for up to 1,000 USDC. You need no gas to pay a
        checkout.
      </P>
      <SubsectionHeading>On the checkout page</SubsectionHeading>
      <P>In test mode, a wallet with too little test USDC gets a button that fills it.</P>
      <SubsectionHeading>From your code</SubsectionHeading>
      <Sample file="api/test.ts#testFaucet" />
      <P>
        `amount` is in whole USDC. A second request in a day fails with `wallet_already_funded`. The server needs the key
        that made its test token; without it the answer is `faucet_unavailable`.
      </P>
      <SectionHeading>Test things that take time</SectionHeading>
      <List
        items={[
          "**Renewals.** A product with the interval `minutely` renews every minute. Cancel it afterwards.",
          "**Trials.** Set `trialMinutes` instead of `trialDays`.",
          "**A failed renewal.** Send the test USDC away from the wallet, or take back the approval. The status becomes `past_due`.",
          "**Refunds.** Send test USDC back from the payout wallet. That one is your own transaction, so the wallet needs a little test gas from a faucet of the network.",
          "**Webhooks.** See [test on your machine](/webhook-testing).",
        ]}
      />
    </>
  );
}
