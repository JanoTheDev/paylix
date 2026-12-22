import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Next.js (App Router)" };

export default function Page() {
  return (
    <>
      <PageHeading title="Next.js (App Router)" description="Route handlers for the checkout and for webhooks." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000`}</CodeBlock>
      <SectionHeading>Client</SectionHeading>
      <Sample file="next-app/lib/paylix.ts" as="lib/paylix.ts" />
      <P>Import it only in server code. Variables without `NEXT_PUBLIC_` do not reach the browser.</P>
      <SectionHeading>Create a checkout</SectionHeading>
      <Sample file="next-app/app/api/checkout/route.ts" as="app/api/checkout/route.ts" />
      <Sample file="next-app/app/pricing.tsx" as="app/pricing/page.tsx" />
      <P>`currentUser`, `orders` and `events` stand for your own login and database.</P>
      <SectionHeading>Receive webhooks</SectionHeading>
      <Sample file="quickstart/webhook.ts" as="app/api/webhooks/paylix/route.ts" />
      <P>If you have a `middleware.ts` that asks for a login, leave this path out of it.</P>
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
