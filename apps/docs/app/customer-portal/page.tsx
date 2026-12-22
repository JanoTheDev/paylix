import type { Metadata } from "next";
import { Callout, List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Customer portal" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Customer portal"
        description="A page where customers look after their own payments and subscriptions. You do not have to build it."
      />
      <SectionHeading>Send a customer there</SectionHeading>
      <P>Make a link when a signed-in customer presses your button:</P>
      <Sample file="api/customers.ts#createPortalSession" />
      <Callout variant="warning" title="The link is a login">
        Whoever has it is that customer for 30 days. Take the customer id from your session, do not log the address, and
        do not put it in a page others can see.
      </Callout>
      <P>
        Customers can also ask for a link themselves with their email address. Links are in the mails about renewals
        and failed payments too.
      </P>
      <SectionHeading>What customers can do</SectionHeading>
      <List
        items={[
          "See payments and subscriptions, and download invoices and receipts.",
          "[Pause, cancel](/scheduled-cancellation) and undo a planned cancellation.",
          "[Change plan or wallet](/plan-changes) by signing again.",
          "Fix a [failed payment](/failed-payments) and add a backup wallet.",
          "Ask for a [refund](/refunds).",
          "Choose which mails they get.",
        ]}
      />
      <P>
        The portal shows one customer of your team, in the mode of the key that made the link. It cannot be shown inside
        a frame on another site.
      </P>
      <SectionHeading>Build your own</SectionHeading>
      <P>
        Read the same data on your server with [getCustomer](/sdk-reference/customers#getCustomer) and use the
        [subscription calls](/sdk-reference/subscriptions).
      </P>
    </>
  );
}
