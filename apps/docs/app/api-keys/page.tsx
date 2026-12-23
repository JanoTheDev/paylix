import type { Metadata } from "next";
import { Callout, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Keys and modes" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Keys and modes"
        description="Your server proves who it is with a secret key. The key also decides whether you work with test or live data."
      />
      <Table
        head={["Prefix", "Mode", "Limit"]}
        rows={[
          ["`sk_test_`", "Test money on a test network", "250 requests a minute"],
          ["`sk_live_`", "Real money", "100 requests a minute"],
        ]}
      />
      <Callout variant="danger" title="Secret keys stay on your server">
        Never put one in a browser, a mobile app or a repository. A key can create charges, record refunds and read
        every customer of its team and mode.
      </Callout>
      <SectionHeading>What a key may do</SectionHeading>
      <P>
        Everything in the [API reference](/sdk-reference). It cannot manage keys, the team, settings or payout
        wallets: those need a person who is signed in. A request with a key never uses a login cookie, even when
        both are sent.
      </P>
      <P>
        Older accounts may still list publishable keys (`pk_`). No endpoint accepts them, and you can revoke them.
      </P>
      <SectionHeading>Create, rotate, revoke</SectionHeading>
      <List
        items={[
          "**Create** under API Keys. The mode of the dashboard is the mode of the key. The key is shown once.",
          "**Rotate** gives a new key on the same entry. Choose whether the old one stops at once, after 24 hours or after 7 days. Take **at once** when it may have leaked.",
          "**Revoke** and the next request gets 401 `unauthorized`.",
        ]}
      />
      <P>Owners and admins can do this. A new or rotated key asks for your password when you signed in more than 15 minutes ago. Each step is in the [audit log](/audit-logs).</P>
      <SectionHeading>Test and live are separate</SectionHeading>
      <P>
        Products, customers, payments, links, coupons, webhooks and keys belong to one mode. An id from test mode is
        a 404 with a live key. Going live means creating them again: see the [checklist](/going-live).
      </P>
    </>
  );
}
