"use client";

import {
  AreaChart,
  Area,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import type { SubscriptionDay } from "@/lib/analytics";
import { formatAmount, formatDate } from "@/lib/format";
import { chartCardClass, chartTheme, chartTitleClass, shortDay } from "./theme";

export interface MrrChartProps {
  data: SubscriptionDay[];
}

export function MrrChart({ data }: MrrChartProps) {
  const empty = data.every((d) => d.mrrCents === 0);
  return (
    <div className={chartCardClass}>
      <h2 className={chartTitleClass}>MRR ({data.length} days)</h2>
      {empty ? (
        <p className="py-16 text-center text-sm text-foreground-muted">
          No recurring revenue yet.
        </p>
      ) : (
        <ResponsiveContainer width="100%" height={240}>
          <AreaChart data={data}>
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
              tickFormatter={(v) => `$${Math.round(Number(v) / 100).toLocaleString("en-US")}`}
              tick={chartTheme.tick}
              axisLine={false}
              tickLine={false}
              width={56}
            />
            <Tooltip
              contentStyle={chartTheme.tooltipContent}
              labelStyle={chartTheme.tooltipLabel}
              labelFormatter={(d) => formatDate(String(d))}
              formatter={(value) => [formatAmount(Number(value)), "MRR"]}
            />
            <Area
              type="monotone"
              dataKey="mrrCents"
              isAnimationActive={false}
              stroke={chartTheme.series.primary}
              fill={chartTheme.series.primary}
              fillOpacity={0.15}
            />
          </AreaChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
