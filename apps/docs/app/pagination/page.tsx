import type { Metadata } from "next";
import { CodeBlock, List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Paging and filters" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Paging and filters"
        description="Lists give at most 100 rows at a time, newest first. Products come oldest first, up to 200."
      />
      <Table
        head={["SDK", "Query", "Description"]}
        rows={[
          ["`limit`", "`limit`", "Rows per page, 1 to 100. For products 1 to 200."],
          ["`startingAfter`", "`starting_after`", "The id of the last row you have. The page starts after it."],
          ["`createdAfter`", "`created_after`", "From this moment on, the moment included. ISO 8601."],
          ["`createdBefore`", "`created_before`", "Before this moment."],
        ]}
      />
      <SectionHeading>Read everything</SectionHeading>
      <CodeBlock language="ts">{`let startingAfter: string | undefined;
for (;;) {
  const page = await paylix.listPayments({ limit: 100, startingAfter });
  for (const payment of page) await save(payment);
  if (page.length < 100) break;
  startingAfter = page.at(-1)?.id;
}`}</CodeBlock>
      <P>With plain HTTP, the header `X-Paylix-Has-More` says whether there is another page.</P>
      <SectionHeading>Two kinds of answers</SectionHeading>
      <P>
        Most lists answer with the rows themselves. Customers, invoices, refunds, payment requests and webhook deliveries
        answer with an object that holds the rows and `has_more`.
      </P>
      <SectionHeading>Good to know</SectionHeading>
      <List
        items={[
          "A row that is added while you read does not shift the pages.",
          "An unknown filter value is refused with `validation_failed`, not ignored.",
          "Payments can be filtered by your own metadata, by ten keys at most: `?metadata[orderId]=42`.",
          "The other filters of a list are with its method in the API reference.",
        ]}
      />
    </>
  );
}
