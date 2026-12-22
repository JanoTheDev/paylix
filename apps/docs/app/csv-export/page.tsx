import type { Metadata } from "next";
import { CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "CSV export" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="CSV export"
        description="Download payments, invoices, customers, subscriptions and payment requests from the dashboard."
      />
      <P>Every member can download them. You get the mode you are looking at.</P>
      <Table
        head={["Page", "Button", "What is in it"]}
        rows={[
          ["Payments", "**Accounting CSV**", "One row per confirmed payment and one, below zero, per refund. `gross` holds the tax, `net` is gross less the platform fee. Amounts are whole units: `10.5`. Search, status and dates of the page count."],
          ["Invoices", "**Export CSV**", "One row per invoice. Amounts are cents: `1050`. Search and dates of the page count."],
          ["Customers", "**Export all**", "Every customer, with name, email, phone, country, tax id and wallet."],
          ["Customers", "**Export subscriptions**", "Every subscription, with a column per metadata key."],
          ["Payment requests", "**Export CSV**", "One row per request, 50,000 at most. Amounts are whole units. Search, status and dates of the page count."],
        ]}
      />
      <List
        items={[
          "Files are UTF-8 with commas. Dates are in UTC.",
          "Text that a spreadsheet would run as a formula is made harmless.",
          "A payment list with your metadata is at `/api/payments/export` while you are signed in: whole cents, 50,000 rows at most. When there are more, the answer has the header `X-Paylix-Truncated: true`.",
        ]}
      />
      <SectionHeading>From a script</SectionHeading>
      <P>Exports need a login and do not take an API key. In a script, use the lists of the API:</P>
      <CodeBlock language="bash">{`curl "$PAYLIX_URL/api/payments?limit=100&created_after=2026-01-01T00:00:00Z" \\
  -H "Authorization: Bearer $PAYLIX_SECRET_KEY"`}</CodeBlock>
    </>
  );
}
