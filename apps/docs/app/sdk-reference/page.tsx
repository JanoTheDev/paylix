import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, Sample, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Client and authentication" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Client and authentication"
        description="The API is JSON over HTTPS. The TypeScript SDK has a method for every endpoint; each page here shows both."
      />
      <SectionHeading>SDK</SectionHeading>
      <CodeBlock language="bash">{`npm install @paylix/sdk`}</CodeBlock>
      <Sample file="client.ts#client" as="lib/paylix.ts" />
      <P>It has no dependencies and runs on Node 20 or later, Bun, Deno and Cloudflare Workers.</P>
      <Table
        head={["Option", "Default", "Description"]}
        rows={[
          ["`apiKey`", "", "**Required.** Your `sk_` key. A `pk_` key throws."],
          ["`backendUrl`", "", "**Required.** The address of your Paylix, without a path."],
          ["`timeoutMs`", "30000", "How long one try may take."],
          ["`maxRetries`", "2", "More tries after 429, 5xx and network errors. 0 switches them off."],
          ["`fetch`", "global", "A `fetch` of your own, for a proxy or tests."],
          ["`network`", "", "Only feeds `paylix.network`, with names and explorer addresses. It does not choose where a payment is made."],
        ]}
      />
      <SectionHeading>Plain HTTP</SectionHeading>
      <CodeBlock language="bash">{`export PAYLIX_URL=https://pay.example.com
export PAYLIX_SECRET_KEY=sk_test_...

curl "$PAYLIX_URL/api/products" -H "Authorization: Bearer $PAYLIX_SECRET_KEY"`}</CodeBlock>
      <P>
        For other languages, your server has an OpenAPI file at `/api/openapi.json` to generate a client from.
      </P>
      <Callout variant="danger" title="Only on your server">
        The key can do everything with your payments. Do not call the API from a browser or an app.
      </Callout>
      <SectionHeading>Amounts</SectionHeading>
      <Table
        head={["Where", "Unit", "10 USDC"]}
        rows={[
          ["Payments, refunds, invoices, coupons, events", "Cents, a number", "`1000`"],
          ["Prices, checkout totals, payment requests", "Smallest unit of the token, a string", "`\"10000000\"`"],
          ["Test faucet", "Whole USDC, a number", "`10`"],
        ]}
      />
      <SectionHeading>Networks the SDK knows</SectionHeading>
      <P>
        `NETWORKS` lists every network with its name and explorer. `available` is false for those no server can offer yet:
        Solana, Bitcoin and Litecoin.
      </P>
      <SectionHeading>What stays the same</SectionHeading>
      <List
        items={[
          "Fields, events and error codes are added without notice. Ignore what you do not know.",
          "Fields and codes are not removed or renamed without a line in the [changelog](/changelog).",
          "Texts of errors can change. Decide on `code`.",
          "While the SDK version starts with 0, breaking changes come with a new second number: see [SDK migration](/sdk-migration).",
        ]}
      />
      <SectionHeading>Every method</SectionHeading>
      <P>
        See [checkouts](/sdk-reference/checkout), [subscriptions](/sdk-reference/subscriptions),
        [payments and refunds](/sdk-reference/payments), [customers](/sdk-reference/customers),
        [products](/sdk-reference/products), [payment links](/sdk-reference/payment-links),
        [payment requests](/sdk-reference/payment-requests), [coupons](/sdk-reference/coupons),
        [blocklist](/sdk-reference/blocklist), [webhooks](/sdk-reference/webhooks) and the
        [test faucet](/sdk-reference/test).
      </P>
    </>
  );
}
