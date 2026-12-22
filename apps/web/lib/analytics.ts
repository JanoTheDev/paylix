import { NETWORKS } from "@paylix/config/networks";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import type { Ctx } from "@/lib/org-scope";

/**
 * The merchant's numbers, worked out by Postgres. Days are UTC days, money is
 * integer cents.
 *
 * Revenue: confirmed payments minus refunds, each on the day it happened, with
 * the tax in it and before the platform fee.
 * MRR: what running subscriptions pay per 30 days, as the customer signed it,
 * without tax. Trials, gifts and paused subscriptions pay nothing.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export const RANGES = [7, 30, 90] as const;
export type Range = (typeof RANGES)[number];

export function readRange(value: string | null | undefined): Range {
  return RANGES.find((range) => String(range) === value) ?? 30;
}

const day = (date: Date) => date.toISOString().slice(0, 10);

/** The last `days` days, today included. */
function windowOf(days: number) {
  const now = Date.now();
  return { from: day(new Date(now - (days - 1) * DAY_MS)), to: day(new Date(now)) };
}

const dayOf = (column: string) => sql.raw(`(${column} at time zone 'UTC')::date`);

/** Base units per cent of every known token. Tokens without cents have no price here. */
const UNITS = sql.join(
  Object.values(NETWORKS).flatMap((network) =>
    Object.entries(network.tokens as Record<string, { decimals: number }>)
      .filter(([, token]) => token.decimals >= 2)
      .map(
        ([symbol, token]) =>
          sql`(${network.key}, ${symbol}, ${`1${"0".repeat(token.decimals - 2)}`}::numeric)`,
      ),
  ),
  sql`, `,
);

/** One row per subscription that ever paid: from when, until when, and how much a month. */
const paying = ({ organizationId, livemode }: Ctx) => sql`
  units(network_key, token_symbol, per_cent) as (values ${UNITS}),
  paying as (
    select
      s.customer_id,
      greatest(s.created_at, s.trial_ends_at) as started,
      case
        when s.status in ('cancelled', 'expired') then coalesce(s.cancelled_at, s.updated_at)
        when s.status = 'paused' then coalesce(s.paused_at, s.updated_at)
      end as ended,
      -- Rows from before the signed amount was kept only have today's price.
      coalesce(
        greatest(coalesce(s.amount, p.amount * s.quantity) / u.per_cent - s.tax_cents, 0)
          * 2592000 / nullif(s.interval_seconds, 0),
        0
      ) as cents
    from subscriptions s
    left join units u on u.network_key = s.network_key and u.token_symbol = s.token_symbol
    left join product_prices p on s.amount is null and p.product_id = s.product_id
      and p.network_key = s.network_key and p.token_symbol = s.token_symbol
    where s.organization_id = ${organizationId} and s.livemode = ${livemode}
      and not s.is_gift
      -- Only a first payment puts a subscription on the chain.
      and s.on_chain_id is not null
      and s.status in ('active', 'past_due', 'paused', 'cancelled', 'expired')
  )`;

export interface RevenueDay {
  date: string;
  cents: number;
}

export async function revenueByDay(ctx: Ctx, days: number): Promise<RevenueDay[]> {
  const { from, to } = windowOf(days);
  const rows = await db.execute<{ date: string; cents: string }>(sql`
    with moved as (
      select ${dayOf("created_at")} as day, sum(amount) as cents from payments
      where organization_id = ${ctx.organizationId} and livemode = ${ctx.livemode}
        and status = 'confirmed' and created_at >= ${from}::timestamp at time zone 'UTC'
      group by 1
      union all
      select ${dayOf("created_at")}, -sum(amount) from refunds
      where organization_id = ${ctx.organizationId} and livemode = ${ctx.livemode}
        and status = 'confirmed' and created_at >= ${from}::timestamp at time zone 'UTC'
      group by 1
    )
    select to_char(d, 'YYYY-MM-DD') as date, coalesce(sum(moved.cents), 0) as cents
    from generate_series(${from}::date, ${to}::date, interval '1 day') d
    left join moved on moved.day = d::date
    group by d order by d`);
  return rows.map((row) => ({ date: row.date, cents: Number(row.cents) }));
}

export interface SubscriptionDay {
  date: string;
  mrrCents: number;
  active: number;
}

/** MRR and paying subscriptions at the end of each day. */
export async function subscriptionsByDay(ctx: Ctx, days: number): Promise<SubscriptionDay[]> {
  const { from, to } = windowOf(days);
  const rows = await db.execute<{ date: string; mrr: string; active: string }>(sql`
    with ${paying(ctx)},
    change as (
      select greatest(${dayOf("started")}, ${from}::date) as day, sum(cents) as cents, count(*) as n
      from paying where ended is null or ended > started group by 1
      union all
      select greatest(${dayOf("ended")}, ${from}::date), -sum(cents), -count(*)
      from paying where ended > started group by 1
    ),
    per_day as (select day, sum(cents) as cents, sum(n) as n from change group by day)
    select
      to_char(d, 'YYYY-MM-DD') as date,
      round(sum(coalesce(per_day.cents, 0)) over (order by d)) as mrr,
      sum(coalesce(per_day.n, 0)) over (order by d) as active
    from generate_series(${from}::date, ${to}::date, interval '1 day') d
    left join per_day on per_day.day = d::date
    order by d`);
  return rows.map((row) => ({
    date: row.date,
    mrrCents: Number(row.mrr),
    active: Number(row.active),
  }));
}

export interface Churn {
  /** Share of the customers who paid at the start and pay nothing now. NULL: nobody did. */
  customers: number | null;
  /** Share of the MRR of those customers that is gone. New customers do not hide it. */
  revenue: number | null;
}

/** Per customer, so a change of plan or wallet is not a customer lost. */
export async function churn(ctx: Ctx, days: number): Promise<Churn> {
  const start = sql`${windowOf(days).from}::timestamp at time zone 'UTC'`;
  const [row] = await db.execute<Record<"had" | "lost" | "mrr" | "mrr_lost", string>>(sql`
    with ${paying(ctx)},
    per_customer as (
      select
        count(*) filter (where started <= ${start} and (ended is null or ended > ${start})) as had,
        count(*) filter (where ended is null and started <= now()) as has,
        coalesce(sum(cents) filter (where started <= ${start} and (ended is null or ended > ${start})), 0) as was,
        coalesce(sum(cents) filter (where ended is null and started <= now()), 0) as is_now
      from paying group by customer_id
    )
    select
      count(*) as had,
      count(*) filter (where has = 0) as lost,
      coalesce(sum(was), 0) as mrr,
      coalesce(sum(greatest(was - is_now, 0)), 0) as mrr_lost
    from per_customer where had > 0`);
  const had = Number(row.had);
  const mrr = Number(row.mrr);
  return {
    customers: had > 0 ? Number(row.lost) / had : null,
    revenue: mrr > 0 ? Number(row.mrr_lost) / mrr : null,
  };
}

/** Customers with a confirmed payment in the window. */
export async function payingCustomers(ctx: Ctx, days: number): Promise<number> {
  const [row] = await db.execute<{ n: string }>(sql`
    select count(distinct customer_id) as n from payments
    where organization_id = ${ctx.organizationId} and livemode = ${ctx.livemode}
      and status = 'confirmed' and amount > 0
      and created_at >= ${windowOf(days).from}::timestamp at time zone 'UTC'`);
  return Number(row.n);
}

export interface Totals {
  revenueCents: number;
  payments: number;
  active: number;
  gifts: number;
  trialing: number;
  convertingSoon: number;
  pastDue: number;
  paused: number;
  /** Share of finished trials that led to a payment. NULL: none finished. */
  trialConversion: number | null;
}

/** Everything since the beginning, and how the subscriptions stand now. */
export async function totals(ctx: Ctx): Promise<Totals> {
  const [row] = await db.execute<Record<string, string>>(sql`
    select * from (
      select
        coalesce(sum(amount - refunded_cents) filter (where status = 'confirmed'), 0) as revenue,
        count(*) as payments
      from payments
      where organization_id = ${ctx.organizationId} and livemode = ${ctx.livemode}
    ) p cross join (
      select
        count(*) filter (where status = 'active' and not is_gift) as active,
        count(*) filter (where status = 'active' and is_gift) as gifts,
        count(*) filter (where status = 'trialing') as trialing,
        count(*) filter (where status = 'trialing' and trial_ends_at <= now() + interval '7 days') as soon,
        count(*) filter (where status = 'past_due') as past_due,
        count(*) filter (where status = 'paused') as paused,
        count(*) filter (where trial_ends_at is not null and status <> 'trialing') as trials,
        count(*) filter (where trial_ends_at is not null and status <> 'trialing' and on_chain_id is not null) as converted
      from subscriptions
      where organization_id = ${ctx.organizationId} and livemode = ${ctx.livemode}
    ) s`);
  const trials = Number(row.trials);
  return {
    revenueCents: Number(row.revenue),
    payments: Number(row.payments),
    active: Number(row.active),
    gifts: Number(row.gifts),
    trialing: Number(row.trialing),
    convertingSoon: Number(row.soon),
    pastDue: Number(row.past_due),
    paused: Number(row.paused),
    trialConversion: trials > 0 ? Number(row.converted) / trials : null,
  };
}
