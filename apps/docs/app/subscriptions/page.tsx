import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Subscriptions" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Subscriptions"
        description="The customer signs once. Paylix then collects every period from their wallet, and pays the gas."
      />
      <SectionHeading>Start one</SectionHeading>
      <P>
        Create a [product](/products) of type `subscription` with a billing interval, then send the customer to a
        checkout:
      </P>
      <Sample file="api/subscriptions.ts#createSubscription" />
      <P>
        `checkoutId` is the id of the checkout. The subscription gets its own id when the first payment is confirmed: it is
        in `subscription.created`, and in [getCheckout](/sdk-reference/checkout#getCheckout) as `subscriptionId`.
      </P>
      <SectionHeading>What the customer agrees to</SectionHeading>
      <P>
        They sign the amount, the interval, the token and your wallet, and allow the contract to take that amount every
        period. The contract holds everybody to it: it refuses a higher amount, a charge that comes too early and
        another receiver. The money stays in their wallet until each charge.
      </P>
      <Callout title="Why the wallet shows a much larger number">
        The approval in the token is for 1,000 periods, so that the customer does not have to sign again every month. For a
        plan of 10 USDC the wallet shows 10,000 USDC, and more when they have other subscriptions. Paylix can still take
        only the signed amount per period.
      </Callout>
      <SectionHeading>Renewals</SectionHeading>
      <List
        items={[
          "Paylix charges when a period is over. You get `subscription.charged` and an invoice is made.",
          "Periods have a fixed length. `monthly` is 30 days, so the day of the month moves.",
          "Missed periods are waived. If the server was down for three periods, the customer pays once and the next date is one interval later.",
          "For plans of four weeks or longer the customer gets a mail three days before.",
        ]}
      />
      <SectionHeading>Status</SectionHeading>
      <Table
        head={["Status", "Meaning", "Give access?"]}
        rows={[
          ["`trialing`", "In a [free trial](/free-trials), or [changed plan or wallet](/plan-changes) and paid until the first charge of the new one.", "Yes"],
          ["`active`", "Paid.", "Yes"],
          ["`paused`", "On hold, not charged.", "Your choice"],
          ["`past_due`", "A renewal failed and is tried again: see [failed payments](/failed-payments).", "Your choice"],
          ["`trial_conversion_failed`", "The first charge failed, after a trial or after a change of plan or wallet.", "No"],
          ["`cancelled`", "Over. It is never charged again.", "No"],
          ["`expired`", "Reached its end.", "No"],
        ]}
      />
      <SectionHeading>Who has access</SectionHeading>
      <P>
        Follow the events and keep the status with your user, or ask when you need it. Ask for one customer: the list
        holds at most 100 rows a page.
      </P>
      <Sample file="api/subscriptions.ts#listSubscriptions" />
      <Callout title="Customers can leave without you">
        A customer can also cancel on the contract itself, or take back the token approval in their wallet. The first
        arrives as `subscription.cancelled`, the second as a failed renewal.
      </Callout>
      <SectionHeading>Changing a subscription</SectionHeading>
      <List
        items={[
          "[Pause and cancel](/scheduled-cancellation)",
          "[Change plan or wallet](/plan-changes)",
          "Give one period for free with [compCharge](/sdk-reference/subscriptions#compCharge), or move the next date with [rescheduleSubscription](/sdk-reference/subscriptions#rescheduleSubscription).",
        ]}
      />
    </>
  );
}
