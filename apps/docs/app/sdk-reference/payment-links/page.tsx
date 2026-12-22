import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Payment links" };

export default function Page() {
  return (
    <>
      <PageHeading title="Payment links" description="Links that many people can pay." />
      <P>The guide is [Payment links](/payment-links).</P>
      <ApiGroup group="payment-links" />
    </>
  );
}
