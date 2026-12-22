import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Checkouts" };

export default function Page() {
  return (
    <>
      <PageHeading title="Checkouts" description="Create a checkout for one buyer, and see what became of it." />
      <P>The guide is [Checkout](/checkout). Authentication and errors are the same for [every call](/sdk-reference).</P>
      <ApiGroup group="checkout" />
    </>
  );
}
