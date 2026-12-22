import type { Metadata } from "next";
import { List, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Gift subscriptions" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Gift subscriptions"
        description="Give a customer a subscription without a wallet or a payment: for partners, testers, or to make up for a problem."
      />
      <Sample file="api/subscriptions.ts#giftSubscription" />
      <List
        items={[
          "The customer must exist. Use your own id or the one from Paylix.",
          "The product must be a subscription. Nothing is on chain and nothing is ever charged.",
          "Without `expiresAt` the gift has no end. You can cancel it at once; it has no paid period to wait for and cannot be paused.",
          "Customers on the [blocklist](/blocklist) are refused with `blocked`.",
        ]}
      />
      <SectionHeading>Events</SectionHeading>
      <P>
        You get `subscription.created` with `gift` set to true and the on-chain fields null. When it ends you get
        `subscription.cancelled` with reason `gift_expired`, and the status is `cancelled`.
      </P>
    </>
  );
}
