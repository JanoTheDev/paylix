import type { Metadata } from "next";
import { List, P, PageHeading, SectionHeading, Table } from "@/components/docs";

export const metadata: Metadata = { title: "Analytics" };

export default function Page() {
  return (
    <>
      <PageHeading
        title="Analytics"
        description="Recurring revenue, income, subscribers and failed payments over 7, 30 or 90 days. In the dashboard only."
      />
      <SectionHeading>What the numbers mean</SectionHeading>
      <Table
        head={["Number", "How it is counted"]}
        rows={[
          ["MRR", "The prices of running subscriptions, brought to a month. Past due ones count, trials do not."],
          ["Revenue", "Confirmed payments of the day. Refunds are not taken off."],
          ["Active subscribers", "Subscriptions that ran on that day."],
          ["Failed charge rate", "Failed payments out of confirmed and failed ones."],
          ["ARPU", "Revenue of the period, divided by the customers who paid in it."],
        ]}
      />
      <SectionHeading>Good to know</SectionHeading>
      <List
        items={[
          "Days are in UTC. Numbers can be five minutes old.",
          "Amounts are cents of the token. A payment in WETH or WBTC is not turned into dollars, so read the totals with care if you take those.",
          "Test and live are apart.",
        ]}
      />
      <P>For your own reports, use the [CSV export](/csv-export) or [list payments](/sdk-reference/payments#listPayments).</P>
    </>
  );
}
