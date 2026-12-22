import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Audit log" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Audit log"
        description="Who did what, and when. Open Audit Log in the dashboard."
      />
      <P>
        You can search it and filter by action, kind and date. Each line has the time, the person or key, the action, the
        thing it was done to, and the address it came from.
      </P>
      <SectionHeading>What is written down</SectionHeading>
      <List
        items={[
          "API keys: created, rotated, revoked",
          "Webhook endpoints: created, changed, secret rotated, deleted",
          "Products, payment links, checkout links, payment requests and coupons",
          "Subscriptions: cancelled, gifts, free periods, moved dates",
          "Refunds and refund requests",
          "Customers: deleted, and the download of everything about one. The [CSV files](/csv-export) are not written down",
          "People: sign-ins, invitations and roles",
          "Blocklist entries",
          "Settings, the payout wallet included",
        ]}
      />
      <P>Entries cannot be changed or deleted in Paylix, and they are kept until the operator removes them.</P>
    </>
  );
}
