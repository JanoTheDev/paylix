"use client";

import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import type { SubscriptionDay } from "@/lib/analytics";
import { formatDate } from "@/lib/format";
import { chartCardClass, chartTheme, chartTitleClass, shortDay } from "./theme";

export interface SubscriptionsChartProps {
  data: SubscriptionDay[];
}

export function SubscriptionsChart({ data }: SubscriptionsChartProps) {
  const empty = data.every((d) => d.active === 0);
  return (
    <div className={chartCardClass}>
      <h2 className={chartTitleClass}>Active subscriptions ({data.length} days)</h2>
      {empty ? (
        <p className="py-16 text-center text-sm text-foreground-muted">
          No subscriptions in the last {data.length} days.
        </p>
      ) : (
        <ResponsiveContainer width="100%" height={240}>
          <LineChart data={data}>
            <CartesianGrid strokeDasharray="3 3" stroke={chartTheme.gridStroke} />
            <XAxis
              dataKey="date"
              tickFormatter={shortDay}
              tick={chartTheme.tick}
              axisLine={chartTheme.axisLine}
              tickLine={false}
              interval="preserveStartEnd"
            />
            <YAxis
              tick={chartTheme.tick}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
              width={40}
            />
            <Tooltip
              contentStyle={chartTheme.tooltipContent}
              labelStyle={chartTheme.tooltipLabel}
              labelFormatter={(d) => formatDate(String(d))}
            />
            <Line
              type="monotone"
              dataKey="active"
              isAnimationActive={false}
              name="Active"
              stroke={chartTheme.series.primary}
              strokeWidth={2}
              dot={false}
            />
          </LineChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
