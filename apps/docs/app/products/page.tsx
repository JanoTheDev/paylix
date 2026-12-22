import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Products and prices" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Products and prices"
        description="A product says what you sell and what it costs in each token. Create them in the dashboard or with the API."
      />
      <Sample file="api/products.ts#createProduct" />
      <SectionHeading>Prices</SectionHeading>
      <P>One product can have a price per network and token. The buyer picks, unless the checkout is fixed to one.</P>
      <Callout variant="warning" title="A price is a whole number in the token's smallest unit">
        `"10000000"` is 10 USDC, because USDC has 6 decimals. `"10.00"` is refused, and `"10"` would be 0.00001 USDC.
        Decimals differ per token: see [amounts and decimals](/supported-chains#amounts-and-decimals).
      </Callout>
      <CodeBlock language="ts">{`prices: [
  { networkKey: "base", tokenSymbol: "USDC", amount: "10000000" }, // 10 USDC, 6 decimals
  { networkKey: "base", tokenSymbol: "DAI", amount: "10000000000000000000" }, // 10 DAI, 18 decimals
]`}</CodeBlock>
      <P>
        Payments, refunds, invoices and coupons are in cents instead: `1000` is 10.00. A changed price counts for new
        checkouts. Running subscriptions keep the amount the customer signed.
      </P>
      <SectionHeading>Billing intervals</SectionHeading>
      <P>A product of type `subscription` needs a `billingInterval`. Periods have a fixed length:</P>
      <Table
        head={["Interval", "Length"]}
        rows={[
          ["`weekly`", "7 days"],
          ["`biweekly`", "14 days"],
          ["`monthly`", "30 days, not a calendar month"],
          ["`quarterly`", "90 days"],
          ["`yearly`", "365 days"],
          ["`minutely`", "1 minute, only in test mode"],
        ]}
      />
      <SectionHeading>Options</SectionHeading>
      <List
        items={[
          "**Quantity.** Set `allowQuantity`, with `minQuantity` and `maxQuantity` if you like, and pass `quantity` to the checkout. Otherwise more than one is refused with `quantity_not_allowed`.",
          "**Buyer details.** `checkoutFields` asks for `firstName`, `lastName`, `email` or `phone`.",
          "**Trial.** `trialDays`, or `trialMinutes` for tests: see [free trials](/free-trials).",
          "**Tax.** `taxRateBps` and `taxLabel`: see [tax](/tax).",
        ]}
      />
      <P>
        While a buyer's payment for a product is being confirmed, its `type` and `billingInterval` cannot be changed: 409
        `relay_in_flight`. Try again after a few minutes.
      </P>
      <P>Archive a product in the dashboard to stop selling it. Its subscriptions go on.</P>
    </>
  );
}
