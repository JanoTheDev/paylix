import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Tax" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Tax"
        description="Set a rate on a product and the checkout adds it. What the buyer sees, signs and pays is the total with tax, and the invoice shows the parts."
      />
      <CodeBlock language="ts">{`await paylix.updateProduct(productId, {
  taxRateBps: 2100, // 21%
  taxLabel: "VAT 21%",
  reverseChargeEligible: true,
});`}</CodeBlock>
      <List
        items={[
          "Prices are without tax. Tax comes on top, after a coupon.",
          "A product without a rate has no tax, wherever the buyer is.",
          "The rate is the same for every country. Paylix does not look up the buyer's rate for you.",
        ]}
      />
      <SectionHeading>Businesses in other EU countries</SectionHeading>
      <P>
        With `reverseChargeEligible`, tax drops to 0 when the buyer gives a VAT id of another EU country than yours. The
        invoice then says **Reverse charge**. Paylix checks how the id is written, not whether it exists. Set your own
        country under **Settings, Business Profile**.
      </P>
      <Callout variant="warning" title="You are the seller">
        Paylix computes with the rate you give and prints it. Which rate is right, and filing the tax, is up to you.
      </Callout>
      <SectionHeading>Looking up a rate</SectionHeading>
      <P>
        `POST /api/tax/preview` answers with the standard rate of a country from a built-in table: VAT in the EU, the
        UK, Norway and Switzerland, and sales tax per US state without local parts. It changes nothing at the
        checkout and needs no key.
      </P>
      <CodeBlock language="bash">{`curl -X POST "$PAYLIX_URL/api/tax/preview" \\
  -H "Content-Type: application/json" \\
  -d '{"country": "DE", "subtotalCents": 10000}'`}</CodeBlock>
    </>
  );
}
