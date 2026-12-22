import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Express and Fastify" };

export default function Page() {
  return (
    <>
      <PageHeading title="Express and Fastify" description="A small server that creates checkouts and receives webhooks." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000
ACCEPT_TEST_EVENTS=true          # never on your live server`}</CodeBlock>
      <SectionHeading>Express</SectionHeading>
      <P>The webhook route stands before `express.json()`, because it needs the raw body.</P>
      <Sample file="express/src/server.ts" as="src/server.ts" />
      <P>`currentUser`, `orders` and `events` stand for your own login and database. Put them in `src/your-app.ts`; [the
        quickstart](/quickstart#5-create-a-checkout-on-your-server) has one to start with.</P>
      <SectionHeading>Fastify</SectionHeading>
      <P>The checkout route is the same. For webhooks, let Fastify hand over the body as text:</P>
      <Sample file="express/src/fastify.ts" as="src/server.ts" />
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
