import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Coupons" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Coupons"
        description="Codes that lower the price at checkout, by a percentage or a fixed amount."
      />
      <P>Create them under **Coupons** or with the API. Letter case does not matter: `welcome10` finds `WELCOME10`.</P>
      <Sample file="api/coupons.ts#createCoupon" />
      <SectionHeading>Where a coupon works</SectionHeading>
      <Table
        head={["Duration", "One-time products", "Subscriptions"]}
        rows={[
          ["`once`", "Yes", "The first charge is lower"],
          ["`repeating`", "Yes", "The first `durationInCycles` charges are lower"],
          ["`forever`", "Yes", "Yes, every charge is lower"],
        ]}
      />
      <List
        items={[
          "On a subscription, `once` and `repeating` need a token with an [EIP-2612 permit](/supported-chains#how-buyers-sign), such as USDC. They are refused when a customer changes [plan or wallet](/plan-changes).",
          "A [payment request](/payment-requests) takes no coupon.",
          "A fixed amount (`amountOffCents`) fits tokens that follow a currency, such as USDC. On WETH or WBTC it is refused.",
          "`redeemBy` is the last moment a code works. `firstTimeCustomerOnly` refuses customers who bought before.",
          "`maxRedemptions` holds when many buyers use a code at the same moment.",
          "A coupon that brings the total to zero is refused with `zero_amount`: nothing could be paid.",
          "Tax is computed on the price after the discount.",
        ]}
      />
      <SectionHeading>At the checkout</SectionHeading>
      <P>
        Buyers type the code on the checkout page. Your server can also set it before sending the buyer there, with
        [applyCouponToCheckout](/sdk-reference/checkout#applyCouponToCheckout). The buyer has to have a currency first,
        so fix the checkout to one.
      </P>
      <Callout title="Event">
        `coupon.redeemed` is sent when a payment with a coupon is confirmed, or when a [trial](/free-trials) with a coupon starts. See the
        [event](/webhook-events#coupon-redeemed).
      </Callout>
    </>
  );
}
