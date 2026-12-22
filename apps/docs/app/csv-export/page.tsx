import type { Metadata } from "next";
import { Callout, CodeBlock, List, P, PageHeading, SectionHeading } from "@/components/docs";

export const metadata: Metadata = { title: "CSV export" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="CSV export"
        description="Download payments and customers from the dashboard, and subscriptions and invoices by address."
      />
      <P>
        Press **Export CSV** on Payments or Customers. You get the mode you are looking at. The others have no button; open
        the address while you are signed in:
      </P>
      <List
        items={[
          "`/api/payments/export`, with `?status=confirmed` if you like",
          "`/api/customers/export`",
          "`/api/subscriptions/export`, with `?status=active` if you like",
          "`/api/invoices/export`",
        ]}
      />
      <SectionHeading>What is in it</SectionHeading>
      <List
        items={[
          "UTF-8 with commas. Dates are ISO 8601 in UTC, amounts are whole cents.",
          "Each metadata key has a column of its own, such as `metadata.orderId`.",
          "Text that a spreadsheet would run as a formula is made harmless.",
        ]}
      />
      <Callout variant="warning" title="50,000 rows at most">
        When there are more, the answer has the header `X-Paylix-Truncated: true` and the file stops there. Use the API with
        [paging](/pagination) for the rest.
      </Callout>
      <SectionHeading>From a script</SectionHeading>
      <P>Exports need a login and do not take an API key. In a script, use the lists of the API:</P>
      <CodeBlock language="bash">{`curl "$PAYLIX_URL/api/payments?limit=100&created_after=2026-01-01T00:00:00Z" \\
  -H "Authorization: Bearer $PAYLIX_SECRET_KEY"`}</CodeBlock>
    </>
  );
}
