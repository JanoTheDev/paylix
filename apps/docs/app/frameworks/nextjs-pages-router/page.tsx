import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Next.js (Pages Router)" };

export default function Page() {
  return (
    <>
      <PageHeading title="Next.js (Pages Router)" description="API routes for the checkout and for webhooks." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000
ACCEPT_TEST_EVENTS=true          # never on your live server`}</CodeBlock>
      <SectionHeading>Client</SectionHeading>
      <Sample file="next-pages/lib/paylix.ts" as="lib/paylix.ts" />
      <SectionHeading>Create a checkout</SectionHeading>
      <Sample file="next-pages/pages/api/checkout.ts" as="pages/api/checkout.ts" />
      <Sample file="next-app/app/pricing.tsx" as="pages/pricing.tsx" />
      <P>`currentUser`, `orders` and `events` stand for your own login and database. Put them in `lib/your-app.ts`; [the
        quickstart](/quickstart#5-create-a-checkout-on-your-server) has one to start with.</P>
      <SectionHeading>Receive webhooks</SectionHeading>
      <P>Next.js parses the body unless you switch that off.</P>
      <Sample file="next-pages/pages/api/webhooks/paylix.ts" as="pages/api/webhooks/paylix.ts" />
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
