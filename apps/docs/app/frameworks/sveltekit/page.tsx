import type { Metadata } from "next";
import { CodeBlock, P, PageHeading, Sample, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "SvelteKit" };

export default function Page() {
  return (
    <>
      <PageHeading title="SvelteKit" description="A form action for the checkout and an endpoint for webhooks." />
      <SectionHeading>Install</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <CodeBlock language="bash" filename=".env">{`PAYLIX_URL=https://pay.example.com
PAYLIX_SECRET_KEY=sk_test_...
PAYLIX_PRODUCT_ID=...            # the id on the product page
PAYLIX_WEBHOOK_SECRET=whsec_...
APP_URL=http://localhost:3000
ACCEPT_TEST_EVENTS=true          # never on your live server`}</CodeBlock>
      <SectionHeading>Client</SectionHeading>
      <P>Files in `$lib/server` cannot be imported by browser code. SvelteKit sees to that.</P>
      <Sample file="sveltekit/src/lib/server/paylix.ts" as="src/lib/server/paylix.ts" />
      <SectionHeading>Create a checkout</SectionHeading>
      <Sample file="sveltekit/src/routes/checkout/+page.server.ts" as="src/routes/checkout/+page.server.ts" />
      <CodeBlock language="svelte" filename="src/routes/checkout/+page.svelte">{`<script lang="ts">
  let { form } = $props();
</script>

<form method="POST">
  <button>Buy</button>
</form>
{#if form?.error}<p>{form.error}</p>{/if}`}</CodeBlock>
      <P>`currentUser`, `orders` and `events` stand for your own login and database. Put them in `src/lib/server/your-app.ts`; [the
        quickstart](/quickstart#5-create-a-checkout-on-your-server) has one to start with.</P>
      <SectionHeading>Receive webhooks</SectionHeading>
      <P>
        A SvelteKit endpoint gets the same `Request` as Next.js. Take the handler from
        [the quickstart](/quickstart#7-let-paylix-tell-your-server) and save it as
        `src/routes/api/webhooks/paylix/+server.ts`. Its first line becomes
        `POST(&#123; request &#125;)`, it imports from `$lib/server/your-app`, and it reads both variables from `env` instead
        of `process.env`, as the client does.
      </P>
      <SectionHeading>After paying</SectionHeading>
      <P>
        Do not trust that somebody opened your success page. Ask Paylix with the checkout id you saved: see
        [the quickstart](/quickstart#6-pay). Fulfil the order from the webhook.
      </P>
    </>
  );
}
