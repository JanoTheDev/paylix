import { NETWORKS } from "@paylix/config/networks";
import { customers, invoices, payments, refunds } from "@paylix/db/schema";
import { and, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import { csvFilename, csvStream } from "@/lib/csv-response";
import { db } from "@/lib/db";
import { readDays, readSearch } from "@/lib/list-page";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { paymentFilter } from "../filters";

const HEADER = [
  "date",
  "type",
  "customer",
  "gross",
  "fee",
  "tax",
  "net",
  "token",
  "network",
  "transaction",
  "invoice",
  "payment_id",
];

/** Cents as a plain number: 1050 is 10.5, which every spreadsheet can add up. */
const money = (cents: number) => cents / 100;

/**
 * The books: one row per confirmed payment and one, below zero, per refund, on
 * the day each was recorded. `gross` holds the tax; `net` is what reached the
 * merchant's wallet, gross less the platform fee. A refund returns no fee.
 */
export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const params = new URL(request.url).searchParams;
  const { from, before } = readDays(params);
  const filter = and(
    paymentFilter(ctx, readSearch(params), params.get("status")),
    eq(payments.status, "confirmed"),
  );

  const within = (column: typeof payments.createdAt | typeof refunds.createdAt) =>
    and(from ? gte(column, from) : undefined, before ? lt(column, before) : undefined);
  // Postgres' own text of the time: a JavaScript date drops the microseconds.
  const after = (at: SQL, id: SQL, last: { at: string; id: string } | null) =>
    last ? sql`(${at}, ${id}) > (${last.at}::timestamptz, ${last.id}::uuid)` : undefined;

  // The tax in all refunds of the payment up to this one. Each row is the step
  // between two of them, so the cents of several refunds add up to the tax.
  const taxUpTo = (until: SQL) => sql`(
    select round(${payments.taxCents}::numeric * coalesce(sum(r.amount), 0) / nullif(${payments.amount}, 0))::int
    from refunds r where r.payment_id = ${payments.id} and r.status = 'confirmed'
      and (r.created_at, r.id) ${until} (${refunds.createdAt}, ${refunds.id}))`;

  type Row = {
    at: string;
    id: string;
    refund: boolean;
    payment_id: string;
    customer: string;
    gross: number;
    fee: number;
    tax: number;
    token: string;
    network: string;
    tx_hash: string | null;
    invoice: string | null;
  };
  const batch = (last: Row | null, limit: number) =>
    db.execute<Row>(sql`
      select b.at::text as at, b.id, b.refund, b.payment_id,
        coalesce(${customers.email}, ${customers.customerId}) as customer,
        b.gross, b.fee, b.tax, b.token, b.network, b.tx_hash, ${invoices.number} as invoice
      from (
        (select ${payments.createdAt} as at, ${payments.id} as id, false as refund,
          ${payments.id} as payment_id, ${payments.customerId} as customer_id,
          ${payments.amount} as gross, ${payments.fee} as fee, ${payments.taxCents} as tax,
          ${payments.token} as token, ${payments.chain} as network, ${payments.txHash} as tx_hash
        from ${payments}
        where ${and(filter, within(payments.createdAt), after(sql`${payments.createdAt}`, sql`${payments.id}`, last))}
        order by ${payments.createdAt}, ${payments.id} limit ${limit})
        union all
        (select ${refunds.createdAt}, ${refunds.id}, true, ${payments.id}, ${payments.customerId},
          -${refunds.amount}, 0,
          ${taxUpTo(sql`<`)} - ${taxUpTo(sql`<=`)},
          ${payments.token}, ${refunds.networkKey}, ${refunds.txHash}
        from ${refunds} inner join ${payments} on ${payments.id} = ${refunds.paymentId}
        where ${and(filter, eq(refunds.status, "confirmed"), within(refunds.createdAt), after(sql`${refunds.createdAt}`, sql`${refunds.id}`, last))}
        order by ${refunds.createdAt}, ${refunds.id} limit ${limit})
      ) b
      inner join ${customers} on ${customers.id} = b.customer_id
      left join ${invoices} on ${invoices.paymentId} = b.payment_id
      order by b.at, b.id limit ${limit}`);

  return csvStream(csvFilename("accounting", ctx.livemode), HEADER, batch, (row) => [
    new Date(row.at),
    row.refund ? "refund" : "payment",
    row.customer,
    money(row.gross),
    money(row.fee),
    money(row.tax ?? 0),
    money(row.gross - row.fee),
    row.token,
    Object.hasOwn(NETWORKS, row.network)
      ? NETWORKS[row.network as keyof typeof NETWORKS].displayLabel
      : row.network,
    row.tx_hash,
    row.invoice,
    row.payment_id,
  ]);
}
