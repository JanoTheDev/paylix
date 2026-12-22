import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Refunds" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Refunds"
        description="Paylix never holds your money, so you send the refund from your own wallet. Paylix checks it on chain and records it."
      />
      <SectionHeading>From the dashboard</SectionHeading>
      <List
        ordered
        items={[
          "Open **Payments**, find the payment and choose **Refund**.",
          "Send the token back to the buyer's wallet, on the same network.",
          "Paylix finds the transfer, checks it and records the refund.",
        ]}
      />
      <SectionHeading>From your server</SectionHeading>
      <Sample file="api/payments.ts#refundPayment" />
      <P>`amount` is in cents, `txHash` is the transfer you made. Paylix accepts it when:</P>
      <List
        items={[
          "the transaction succeeded on the network of the payment;",
          "it moved the payment's token from the wallet that received the payment to the wallet that paid;",
          "it moved at least the amount of the refund;",
          "all refunds together stay within the payment (`over_refund`);",
          "the transfer is newer than the payment and was not used for another refund (`duplicate`).",
        ]}
      />
      <P>
        `tx_not_found` means the network does not have it yet: try again in a few seconds. Part of a payment can be
        refunded, more than once.
      </P>
      <Callout variant="warning" title="The platform fee is not returned">
        A full refund of 100 USDC costs you 100 USDC, while you received 99.50 at a fee of 0.5%.
      </Callout>
      <SectionHeading>When a customer asks</SectionHeading>
      <P>
        Customers can ask for a refund in the [portal](/customer-portal). You get `refund.requested` and find it under
        **Refund Requests**, where an owner or admin approves it with the transfer or declines it with a reason. The
        customer can have one open request per payment.
      </P>
    </>
  );
}
