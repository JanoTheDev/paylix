import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Coupons" };

export default function Page() {
  return (
    <>
      <PageHeading title="Coupons" description="Discount codes." />
      <P>The guide is [Coupons](/coupons). To put one on a checkout, see [applyCouponToCheckout](/sdk-reference/checkout#applyCouponToCheckout).</P>
      <ApiGroup group="coupons" />
    </>
  );
}
