import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Idempotency and retries" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Idempotency and retries"
        description="When an answer gets lost you do not know whether the work was done. With a key you can ask again without doing it twice."
      />
      <SectionHeading>With the SDK</SectionHeading>
      <P>
        Every `POST` carries a key by itself, and a failed call is tried twice more on 429, 5xx and network errors. That
        covers a short outage. If your process can stop and start the job again, give a key of your own that names the job:
      </P>
      <CodeBlock language="ts">{`await paylix.createCheckout(params, { idempotencyKey: \`order-\${order.id}\` });`}</CodeBlock>
      <SectionHeading>With plain HTTP</SectionHeading>
      <CodeBlock language="bash">{`curl -X POST "$PAYLIX_URL/api/checkout" \\
  -H "Authorization: Bearer $PAYLIX_SECRET_KEY" \\
  -H "Idempotency-Key: order-42" \\
  -H "Content-Type: application/json" \\
  -d '{"productId": "7f1c0f6e-4f0a-4c53-9d61-0a4e5f0c1a00", "customerId": "user_123"}'`}</CodeBlock>
      <SectionHeading>What happens</SectionHeading>
      <Table
        head={["Situation", "Answer"]}
        rows={[
          ["Same key, same request", "The first answer again. Nothing is done twice."],
          ["Same key, another request", "409 `idempotency_key_reused`."],
          ["The first request is still running", "Paylix waits for it. When that takes too long: 503 `idempotency_processing_timeout`. Try again in a moment."],
          ["The first answer was 429 or 5xx", "It was not kept: the request runs again."],
          ["The first answer held a secret", "409 `idempotency_response_not_stored`. The work was done, but the secret is not kept. Rotate it if you missed it."],
        ]}
      />
      <List
        items={[
          "A key lives for 24 hours and has at most 255 characters.",
          "It counts per team, mode and endpoint.",
        ]}
      />
      <Callout variant="tip" title="A good key names the work">
        `order-42` is good. A random value made for each try protects nothing.
      </Callout>
    </>
  );
}
