import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Free trials" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Free trials"
        description="The customer signs at the start and is charged when the trial ends, unless they cancel."
      />
      <P>
        Set `trialDays` on a subscription product, or `trialMinutes` to try it out. The checkout then says when the first
        charge comes and how much it is, before the customer signs.
      </P>
      <P>
        A trial needs a token with an [EIP-2612 permit](/supported-chains#how-buyers-sign), such as USDC: only such a
        signature can wait until the trial ends. A price in another token is refused with `invalid_price`.
      </P>
      <SectionHeading>From start to first charge</SectionHeading>
      <Table
        head={["Moment", "What happens", "Event"]}
        rows={[
          ["Start", "The customer signs. Nothing is charged and nothing is on chain. Status `trialing`.", "`subscription.trial_started`"],
          ["Up to 3 days before the end", "A reminder by mail.", "`subscription.trial_ending`"],
          ["End", "Paylix makes the first charge. Status `active`.", "`subscription.trial_converted`, then `subscription.created`"],
          ["The charge fails", "Status `trial_conversion_failed`.", "`subscription.trial_conversion_failed`"],
          ["Cancelled during the trial", "Nothing is ever charged.", "`subscription.trial_cancelled`"],
        ]}
      />
      <P>
        A wallet that is empty at the end is tried again after 24, 72 and 168 hours. You can also try at once with
        [retryTrial](/sdk-reference/subscriptions#retryTrial), or give more time with
        [extendTrial](/sdk-reference/subscriptions#extendTrial). `missing_signature` means that the signature is gone:
        the customer has to check out again.
      </P>
      <SectionHeading>Who gets a trial</SectionHeading>
      <List
        items={[
          "One trial per product for the same wallet, email address and customer id, also after a cancellation. Dots and `+tags` in Gmail addresses do not count as another address.",
          "An email address is needed, and throwaway addresses are refused.",
          "A wallet that was never used cannot start one.",
        ]}
      />
      <P>
        A customer without a right to a trial sees the price and can subscribe at once. They have to press the button
        that names the price before they are charged.
      </P>
      <Callout variant="tip" title="Try the whole cycle in two minutes">
        In test mode, make a product with `trialMinutes` 1 and `billingInterval` `minutely`. Cancel it when you have
        seen enough.
      </Callout>
      <SectionHeading>When the trial ends</SectionHeading>
      <P>
        `createSubscription` returns `trialEndsAt`: the end if the customer signs now. The real date is in
        `subscription.trial_started`.
      </P>
      <Sample file="api/subscriptions.ts#extendTrial" />
    </>
  );
}
