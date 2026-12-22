import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "Remix" };

export default function Page() {
  return (
    <>
      <PageHeading title="Remix" description="An action for the checkout and a resource route for webhooks. React Router 7 works the same way." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000
ACCEPT_TEST_EVENTS=true          # never on your live server`}</CodeBlock>
      <SectionHeading>Client</SectionHeading>
      <Sample file="remix/app/paylix.server.ts" as="app/paylix.server.ts" />
      <P>The ending `.server.ts` keeps the file out of the browser.</P>
      <SectionHeading>Create a checkout</SectionHeading>
      <Sample file="remix/app/routes/checkout.tsx" as="app/routes/checkout.tsx" />
      <P>`currentUser`, `orders` and `events` stand for your own login and database. Put them in `app/your-app.server.ts`; [the
        quickstart](/quickstart#5-create-a-checkout-on-your-server) has one to start with.</P>
      <SectionHeading>Receive webhooks</SectionHeading>
      <P>
        An action gets the same `Request` as Next.js. Take the handler from
        [the quickstart](/quickstart#7-let-paylix-tell-your-server) and save it as
        `app/routes/webhooks.paylix.ts`. Its first line becomes
        `export async function action(&#123; request &#125;: ActionFunctionArgs)`, and it imports from
        `../your-app.server`.
      </P>
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
