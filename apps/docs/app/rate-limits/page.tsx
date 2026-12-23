import type { Metadata } from "next";
import { CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Rate limits" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Rate limits"
        description="How many requests a key and a visitor can make. The SDK waits and tries again by itself when the wait is short."
      />
      <SectionHeading>Per key</SectionHeading>
      <Table
        head={["Key", "Requests a minute"]}
        rows={[
          ["`sk_test_`", "250"],
          ["`sk_live_`", "100"],
        ]}
      />
      <P>Every answer to a request with a key says where you are:</P>
      <Table
        head={["Header", "Meaning"]}
        rows={[
          ["`RateLimit-Limit`", "Requests allowed in this minute."],
          ["`RateLimit-Remaining`", "Requests left."],
          ["`RateLimit-Reset`", "Seconds until the count starts again."],
          ["`Retry-After`", "Seconds to wait, with a 429 for the limits per key. Some of the limits below answer without it: wait a minute then."],
        ]}
      />
      <SectionHeading>Other limits</SectionHeading>
      <Table
        head={["What", "Limit"]}
        rows={[
          ["Reading a checkout without a key", "600 a minute per address"],
          ["Changing a checkout without a key", "60 a minute per address, 20 per checkout"],
          ["Trying coupon codes", "10 a minute per address and per checkout"],
          ["Opening a payment link", "60 a minute per address"],
          ["Test faucet", "10 a minute per key and per address, once a day per wallet"],
          ["Webhook test events", "20 a minute per team"],
          ["Webhook replays", "10 a minute per endpoint"],
          ["Cancelling subscriptions at once", "50 a day per team. Cancelling at the end of the period and customers who cancel do not count."],
          ["Opening invoice and receipt files", "30 a minute per address"],
          ["Starting teams", "10 a day per person"],
          ["Size of a request", "256 KB, else 413 `body_too_large`"],
        ]}
      />
      <SectionHeading>When you get a 429</SectionHeading>
      <P>
        The code is `rate_limited`. The SDK waits up to 8 seconds by itself. When the server asks for longer it throws, and
        `retryAfterSeconds` says how long:
      </P>
      <CodeBlock language="ts">{`if (err instanceof PaylixError && err.type === "rate_limit") {
  await queue.retryIn(err.retryAfterSeconds ?? 60);
}`}</CodeBlock>
      <List
        items={[
          "Let webhooks tell you about changes instead of asking in a loop.",
          "Read 100 rows a page.",
        ]}
      />
    </>
  );
}
