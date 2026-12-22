import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Payment links" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Payment links"
        description="One address that many people can pay. Put it in a bio, a mail or a QR code; every visitor gets a checkout of their own."
      />
      <P>
        Open **Payment Links** in the dashboard, choose a product and share the address. With the API:
      </P>
      <Sample file="api/payment-links.ts#createPaymentLink" />
      <SectionHeading>Limits and currency</SectionHeading>
      <List
        items={[
          "`maxRedemptions` counts payments, not visits. A used-up link says so to the next visitor.",
          "With `networkKey` and `tokenSymbol` the link has one fixed price. Without them the buyer picks.",
          "A link needs an active product with a price on this server's network. Otherwise creating it fails.",
          "Switch a link off with [archivePaymentLink](/sdk-reference/payment-links#archivePaymentLink), and on again with `isActive`.",
        ]}
      />
      <Callout title="Links, checkout links and payment requests">
        **Checkout Links** in the dashboard make a single checkout for one buyer. To bill one person for something
        that is not a product, send a [payment request](/payment-requests).
      </Callout>
    </>
  );
}
