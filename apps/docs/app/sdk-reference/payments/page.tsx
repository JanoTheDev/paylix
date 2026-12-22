import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Payments and refunds" };

export default function Page() {
  return (
    <>
      <PageHeading title="Payments and refunds" description="Read payments, refunds and invoices, and record a refund." />
      <P>The guides are [Refunds](/refunds) and [Invoices](/invoices). Amounts are in cents.</P>
      <ApiGroup group="payments" />
    </>
  );
}
