"use client";

import dynamic from "next/dynamic";
import { chartCardClass, chartTitleClass } from "./theme";

// recharts is 108 KB and cannot draw on the server, so the page comes first.
const loading = () => (
  <div className={chartCardClass} role="status" aria-busy="true">
    <p className={chartTitleClass}>Loading chart…</p>
    <div className="h-60" />
  </div>
);

const revenueChart = () => import("./revenue-chart");
// Fetches the chart code while the page is still being put together.
if (typeof window !== "undefined") revenueChart().catch(() => {});

export const RevenueChart = dynamic(() => revenueChart().then((m) => m.RevenueChart), {
  ssr: false,
  loading,
});
export const SubscriptionsChart = dynamic(
  () => import("./subscriptions-chart").then((m) => m.SubscriptionsChart),
  { ssr: false, loading },
);
export const MrrChart = dynamic(() => import("./mrr-chart").then((m) => m.MrrChart), {
  ssr: false,
  loading,
});
