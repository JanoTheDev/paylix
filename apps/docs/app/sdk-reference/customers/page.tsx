import type { Metadata } from "next";
import { ApiGroup, P, PageHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Customers" };

export default function Page() {
  return (
    <>
      <PageHeading title="Customers" description="Read and change customers, and make a link to their portal." />
      <P>The guides are [Customers and ids](/customers) and [Customer portal](/customer-portal). Every `id` can be yours or the UUID from Paylix.</P>
      <ApiGroup group="customers" />
    </>
  );
}
