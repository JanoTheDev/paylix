import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Test faucet" };

export default function Page() {
  return (
    <>
      <PageHeading title="Test faucet" description="Test money for your tests." />
      <P>The guide is [Test mode and faucet](/test-mode).</P>
      <ApiGroup group="test" />
    </>
  );
}
