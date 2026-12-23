"use client";

import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  CartesianGrid,
} from "recharts";
import type { RevenueDay } from "@/lib/analytics";
import { formatAmount, formatDate } from "@/lib/format";
import { chartCardClass, chartTheme, chartTitleClass, shortDay } from "./theme";

export interface RevenueChartProps {
  data: RevenueDay[];
}

export function RevenueChart({ data }: RevenueChartProps) {
  const empty = data.every((d) => d.cents === 0);
  return (
    <div className={chartCardClass}>
      <h2 className={chartTitleClass}>Revenue ({data.length} days)</h2>
      {empty ? (
        <p className="py-16 text-center text-sm text-foreground-muted">
          No revenue in the last {data.length} days.
        </p>
      ) : (
        <ResponsiveContainer width="100%" height={240}>
          <BarChart data={data}>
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
              formatter={(value) => [formatAmount(Number(value)), "Revenue"]}
              labelFormatter={(d) => formatDate(String(d))}
            />
            <Bar
              dataKey="cents"
              isAnimationActive={false}
              fill={chartTheme.series.primary}
              radius={[4, 4, 0, 0]}
            />
          </BarChart>
        </ResponsiveContainer>
      )}
    </div>
  );
}
