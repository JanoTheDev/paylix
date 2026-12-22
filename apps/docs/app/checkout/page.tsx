import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Checkout" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Checkout"
        description="The page where a buyer pays. Your server creates one per order, or a payment link creates them for you."
      />
      <Sample file="api/checkout.ts#createCheckout" />
      <P>
        Send the buyer to `checkoutUrl` as it is. The part after `?key=` lets this buyer change the checkout: enter
        details, use a coupon, pick a currency. Do not log it or cut it off.
      </P>
      <P>
        A checkout can be paid for 30 minutes, one from **Checkout Links** in the dashboard for 24 hours. Create it when
        the buyer is ready to pay.
      </P>
      <SectionHeading>Which currency</SectionHeading>
      <List
        items={[
          "Leave out `networkKey` and `tokenSymbol` and the buyer picks one of the product's prices.",
          "Give both and the checkout is fixed to that price.",
        ]}
      />
      <SectionHeading>What a buyer sees</SectionHeading>
      <P>
        They connect a wallet and sign two messages: one lets the contract take the money, the other names
        you, the amount and the order. The contract takes no more than that amount. For a
        [subscription](/subscriptions#what-the-customer-agrees-to) the wallet shows a larger number. Neither is a transaction, so they pay no gas. Paylix sends the payment. **Payment
        seen** appears after a few seconds; the order is complete when the network has confirmed it.
      </P>
      <Callout variant="warning" title="Seen is not paid">
        Fulfil on `payment.confirmed` or on status `completed`, nothing earlier.
      </Callout>
      <SectionHeading>Status</SectionHeading>
      <Table
        head={["Status", "Meaning"]}
        rows={[
          ["`awaiting_currency`", "The buyer has to pick a currency."],
          ["`active`", "Ready to be paid."],
          ["`viewed`", "Opened by the buyer, still payable."],
          ["`abandoned`", "The buyer left. They can come back while it has not expired."],
          ["`relaying`", "The payment was sent and is not confirmed yet."],
          ["`completed`", "Paid. `paymentId` is set."],
          ["`expired`", "Out of time without a payment. `checkout.expired` is sent."],
        ]}
      />
      <P>
        Money that arrives after the end is still booked: an expired checkout becomes `completed` when its payment is
        confirmed.
      </P>
      <SectionHeading>After paying</SectionHeading>
      <P>
        The buyer goes to `successUrl`. Keep the `checkoutId` with your order when you create it, and look it up
        there with [getCheckout](/sdk-reference/checkout#getCheckout). The address alone proves nothing.
      </P>
      <SectionHeading>Metadata</SectionHeading>
      <P>
        Text values you add come back on the payment or subscription and in its events. Put your order id there. Keep
        personal data and internal notes out of it: whoever has the link of the checkout can read it.
      </P>
    </>
  );
}
