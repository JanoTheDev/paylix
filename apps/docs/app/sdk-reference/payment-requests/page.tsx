import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Payment requests" };

export default function Page() {
  return (
    <>
      <PageHeading title="Payment requests" description="Bills for one person." />
      <P>The guide is [Payment requests](/payment-requests).</P>
      <ApiGroup group="payment-requests" />
    </>
  );
}
