"use client";

import Link from "next/link";
import { formatAmount } from "@/lib/format";
import {
  PageShell,
  PageHeader,
  MetricGrid,
  MetricCard,
  Section,
  DataTable,
  EmptyState,
  col,
} from "@/components/paykit";
import { RevenueChart, SubscriptionsChart } from "@/components/charts";
import type { Churn, RevenueDay, SubscriptionDay, Totals } from "@/lib/analytics";

type RecentPayment = {
  id: string;
  amount: number;
  status: string;
  txHash: string | null;
  token: string;
  networkKey: string;
  createdAt: Date;
};

const recentColumns = [
  col.amount<RecentPayment>("amount", "Amount", { withBadge: true, symbolKey: "token" }),
  col.status<RecentPayment>("status", "Status", "payment"),
  col.hash<RecentPayment>("txHash", "Transaction", { networkKeyField: "networkKey" }),
  col.date<RecentPayment>("createdAt", "Date"),
];

const count = (n: number) => n.toLocaleString("en-US");
const percent = (share: number | null) =>
  share === null ? "—" : `${(share * 100).toFixed(1)}%`;

interface OverviewViewProps {
  totals: Totals;
  churn: Churn;
  recentPayments: RecentPayment[];
  revenue: RevenueDay[];
  subscriptions: SubscriptionDay[];
}

export default function OverviewView({
  totals,
  churn,
  recentPayments,
  revenue,
  subscriptions,
}: OverviewViewProps) {
  return (
    <PageShell>
      <PageHeader title="Overview" />

      <MetricGrid>
        <MetricCard
          label="Revenue (30 days)"
          value={formatAmount(revenue.reduce((sum, d) => sum + d.cents, 0))}
          hint="after refunds"
        />
        <MetricCard
          label="Total revenue"
          value={formatAmount(totals.revenueCents)}
          hint="after refunds"
        />
        <MetricCard
          label="MRR"
          value={formatAmount(subscriptions.at(-1)?.mrrCents ?? 0)}
          hint="per 30 days, without tax"
        />
        <MetricCard label="Payments" value={count(totals.payments)} />
      </MetricGrid>

      <Section title="Subscriptions">
        <MetricGrid>
          <MetricCard
            label="Active"
            value={count(totals.active)}
            hint={totals.gifts > 0 ? `and ${count(totals.gifts)} gifts` : undefined}
          />
          <MetricCard
            label="In trial"
            value={count(totals.trialing)}
            hint={`${count(totals.convertingSoon)} end in the next 7 days`}
          />
          <MetricCard label="Past due" value={count(totals.pastDue)} />
          <MetricCard label="Paused" value={count(totals.paused)} />
          <MetricCard label="Trial conversion" value={percent(totals.trialConversion)} />
          <MetricCard
            label="Customer churn (30 days)"
            value={percent(churn.customers)}
            hint="paid 30 days ago, pay nothing now"
          />
        </MetricGrid>
      </Section>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <RevenueChart data={revenue} />
        <SubscriptionsChart data={subscriptions} />
      </div>

      <Section
        title="Recent payments"
        action={
          <Link
            href="/payments"
            className="text-sm text-foreground-muted transition-colors hover:text-foreground"
          >
            View all →
          </Link>
        }
      >
        <DataTable
          columns={recentColumns}
          data={recentPayments}
          emptyState={
            <EmptyState
              title="No payments yet"
              description="Payments will appear here as they come in."
            />
          }
        />
      </Section>
    </PageShell>
  );
}
