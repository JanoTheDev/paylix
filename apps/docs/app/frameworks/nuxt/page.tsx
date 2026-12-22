import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Nuxt" };

export default function Page() {
  return (
    <>
      <PageHeading title="Nuxt" description="Server routes for the checkout and for webhooks." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000`}</CodeBlock>
      <SectionHeading>Client</SectionHeading>
      <Sample file="nuxt/paylix.ts" as="server/utils/paylix.ts" />
      <SectionHeading>Create a checkout</SectionHeading>
      <Sample file="nuxt/checkout.post.ts" as="server/api/checkout.post.ts" />
      <Sample file="nuxt/pricing.vue" as="pages/pricing.vue" />
      <P>`currentUser`, `orders` and `events` stand for your own login and database.</P>
      <SectionHeading>Receive webhooks</SectionHeading>
      <Sample file="nuxt/paylix.post.ts" as="server/api/webhooks/paylix.post.ts" />
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
