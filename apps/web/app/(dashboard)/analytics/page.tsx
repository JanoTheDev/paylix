import Link from "next/link";
import { MrrChart, RevenueChart, SubscriptionsChart } from "@/components/charts";
import { MetricCard, MetricGrid, PageHeader, PageShell } from "@/components/paykit";
import { Button } from "@/components/ui/button";
import {
  churn,
  payingCustomers,
  RANGES,
  readRange,
  revenueByDay,
  subscriptionsByDay,
} from "@/lib/analytics";
import { formatAmount } from "@/lib/format";
import { getActiveOrgOrRedirect } from "@/lib/require-active-org";

const percent = (share: number | null) =>
  share === null ? "—" : `${(share * 100).toFixed(1)}%`;

export default async function AnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{ range?: string | string[] }>;
}) {
  const [ctx, query] = await Promise.all([getActiveOrgOrRedirect(), searchParams]);
  const range = readRange(String(query.range));
  const [revenue, subscriptions, lost, customers] = await Promise.all([
    revenueByDay(ctx, range),
    subscriptionsByDay(ctx, range),
    churn(ctx, range),
    payingCustomers(ctx, range),
  ]);
  const revenueCents = revenue.reduce((sum, d) => sum + d.cents, 0);
  const today = subscriptions[subscriptions.length - 1];

  return (
    <PageShell>
      <PageHeader
        title="Analytics"
        description="Revenue is after refunds. MRR is what running subscriptions pay per 30 days, without tax. Days are UTC."
        action={
          <nav
            aria-label="Time range"
            className="flex gap-1 rounded-md border border-border bg-surface-1 p-1"
          >
            {RANGES.map((days) => (
              <Button key={days} asChild size="sm" variant={range === days ? "default" : "ghost"}>
                <Link
                  href={`/analytics?range=${days}`}
                  aria-current={range === days ? "true" : undefined}
                >
                  {days} days
                </Link>
              </Button>
            ))}
          </nav>
        }
      />

      <MetricGrid>
        <MetricCard label="MRR" value={formatAmount(today.mrrCents)} hint="today" />
        <MetricCard label={`Revenue (${range} days)`} value={formatAmount(revenueCents)} />
        <MetricCard
          label="Paying subscriptions"
          value={today.active.toLocaleString("en-US")}
          hint="today, past due included"
        />
        <MetricCard
          label="Revenue per customer"
          value={customers > 0 ? formatAmount(Math.round(revenueCents / customers)) : "—"}
          hint={`${customers.toLocaleString("en-US")} paid in ${range} days`}
        />
        <MetricCard
          label={`Customer churn (${range} days)`}
          value={percent(lost.customers)}
          hint="paid at the start, pay nothing now"
        />
        <MetricCard
          label={`Revenue churn (${range} days)`}
          value={percent(lost.revenue)}
          hint="MRR lost from those customers"
        />
      </MetricGrid>

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <MrrChart data={subscriptions} />
        <RevenueChart data={revenue} />
        <SubscriptionsChart data={subscriptions} />
      </div>
    </PageShell>
  );
}
