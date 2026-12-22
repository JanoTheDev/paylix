import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Webhooks" };

export default function Page() {
  return (
    <>
      <PageHeading title="Webhooks" description="Manage endpoints and look at deliveries." />
      <P>The guide is [Webhooks](/webhooks). For the content of events see the [event reference](/webhook-events).</P>
      <ApiGroup group="webhooks" />
    </>
  );
}
