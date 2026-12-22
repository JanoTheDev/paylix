import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Analytics" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Analytics"
        description="Revenue, recurring revenue, subscriptions and churn over 7, 30 or 90 days. In the dashboard only."
      />
      <SectionHeading>What the numbers mean</SectionHeading>
      <Table
        head={["Number", "How it is counted"]}
        rows={[
          ["MRR", "What running subscriptions pay per 30 days, without tax. Past due ones count. Trials, gifts and paused ones do not."],
          ["Revenue", "Confirmed payments less refunds, each on its own day. With tax, before the platform fee."],
          ["Paying subscriptions", "Subscriptions that have paid and still run, past due ones included."],
          ["Customer churn", "Of the customers who paid at the start, the part that pays nothing now. A change of plan is not a loss."],
          ["Revenue churn", "The part of the MRR of those customers that is gone."],
          ["Revenue per customer", "Revenue of the period, divided by the customers who paid in it."],
        ]}
      />
      <SectionHeading>Good to know</SectionHeading>
      <List
        items={[
          "Days are in UTC.",
          "Amounts are cents of the token. A payment in WETH or WBTC is not turned into dollars, so read the totals with care if you take those.",
          "Test and live are apart.",
        ]}
      />
      <P>For your own reports, use the [CSV export](/csv-export) or [list payments](/sdk-reference/payments#listPayments).</P>
    </>
  );
}
