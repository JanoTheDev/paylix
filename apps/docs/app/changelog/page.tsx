import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Changelog" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Changelog"
        description="Changes of the server and its API. The SDK has its own page."
      />
      <P>
        Every answer has the header `x-paylix-version`. New fields, events and codes can come at any time and do not change
        it. For the SDK, see [SDK migration](/sdk-migration).
      </P>
      <SectionHeading>Unreleased</SectionHeading>
      <List
        items={[
          "**Checkout.** The link has a key, and only its holder can change the checkout. A key of yours can read and change your checkouts.",
          "**Tax.** Only a rate on the product counts. The buyer sees and signs the total with tax.",
          "**Webhooks.** Eight tries in about three days, one id for all of them, a list of deliveries, and a secret that can be rotated. Private addresses are refused. Events about the server go to `OPERATOR_EMAIL`.",
          "**Subscriptions.** A failed renewal is tried three more times, then the subscription is cancelled. Missed periods are waived. Change of plan or wallet by signing again.",
          "**API.** All resources can be read, with paging and dates. Every `POST` takes an `Idempotency-Key`.",
          "**Payment requests** with your own lines and a due date.",
          "**Contracts.** The server needs version 2. The operator deploys them again: see SELFHOST.md.",
        ]}
      />
      <SectionHeading>2026-04-22</SectionHeading>
      <List
        items={[
          "[Refunds](/refunds), and refund requests from customers.",
          "[Cancel at the end of the period](/scheduled-cancellation), and undo it.",
          "[Gift subscriptions](/gift-subscriptions).",
          "Quantity on products.",
          "[CSV export](/csv-export).",
          "Backup wallets for subscriptions, and more than one wallet per customer.",
          "Longer trials, free periods and moved dates by the seller.",
          "Search and filters in the [audit log](/audit-logs).",
          "Webhook signatures with a time.",
        ]}
      />
    </>
  );
}
