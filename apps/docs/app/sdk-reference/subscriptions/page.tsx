import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Subscriptions" };

export default function Page() {
  return (
    <>
      <PageHeading title="Subscriptions" description="Start, change and end subscriptions." />
      <P>The guide is [Subscriptions](/subscriptions). A subscription has its own id, which is not the id of the checkout that started it.</P>
      <ApiGroup group="subscriptions" />
    </>
  );
}
