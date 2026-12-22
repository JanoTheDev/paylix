import { NETWORKS } from "@paylix/config/networks";
import { customers, invoices, payments, refunds } from "@paylix/db/schema";
import { and, eq, gte, lt, type SQL, sql } from "drizzle-orm";
import { type CsvCell, toCsvLine } from "@/lib/csv";
import { csvFilename } from "@/lib/csv-response";
import { db } from "@/lib/db";
import { readDays } from "@/lib/list-page";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { paymentFilter } from "../filters";

const BATCH = 5_000;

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
 * the day each happened. `gross` holds the tax; `net` is what reached the
 * merchant's wallet, gross less the platform fee. A refund returns no fee.
 *
 * Written while it is read, so its length has no limit.
 */
export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const params = new URL(request.url).searchParams;
  const { from, before } = readDays(params);
  const q = (params.get("q") ?? "").replaceAll("\0", "").trim().slice(0, 200);
  const filter = and(paymentFilter(ctx, q), eq(payments.status, "confirmed"));

  const within = (column: typeof payments.createdAt | typeof refunds.createdAt) =>
    and(from ? gte(column, from) : undefined, before ? lt(column, before) : undefined);
  // Postgres' own text of the time: a JavaScript date drops the microseconds.
  const after = (at: SQL, id: SQL, last: { at: string; id: string } | null) =>
    last ? sql`(${at}, ${id}) > (${last.at}::timestamptz, ${last.id}::uuid)` : undefined;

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
  const batch = (last: { at: string; id: string } | null) =>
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
        order by ${payments.createdAt}, ${payments.id} limit ${BATCH})
        union all
        (select ${refunds.createdAt}, ${refunds.id}, true, ${payments.id}, ${payments.customerId},
          -${refunds.amount}, 0,
          -round(${payments.taxCents}::numeric * ${refunds.amount} / nullif(${payments.amount}, 0))::int,
          ${payments.token}, ${refunds.networkKey}, ${refunds.txHash}
        from ${refunds} inner join ${payments} on ${payments.id} = ${refunds.paymentId}
        where ${and(filter, eq(refunds.status, "confirmed"), within(refunds.createdAt), after(sql`${refunds.createdAt}`, sql`${refunds.id}`, last))}
        order by ${refunds.createdAt}, ${refunds.id} limit ${BATCH})
      ) b
      inner join ${customers} on ${customers.id} = b.customer_id
      left join ${invoices} on ${invoices.paymentId} = b.payment_id
      order by b.at, b.id limit ${BATCH}`);

  async function* lines() {
    yield toCsvLine(HEADER);
    let last: { at: string; id: string } | null = null;
    for (;;) {
      const rows: Row[] = await batch(last);
      let text = "";
      for (const row of rows) {
        const network = Object.hasOwn(NETWORKS, row.network)
          ? NETWORKS[row.network as keyof typeof NETWORKS].displayLabel
          : row.network;
        const cells: CsvCell[] = [
          new Date(row.at),
          row.refund ? "refund" : "payment",
          row.customer,
          money(row.gross),
          money(row.fee),
          money(row.tax ?? 0),
          money(row.gross - row.fee),
          row.token,
          network,
          row.tx_hash,
          row.invoice,
          row.payment_id,
        ];
        text += toCsvLine(cells);
      }
      if (text) yield text;
      if (rows.length < BATCH) return;
      last = rows[rows.length - 1];
    }
  }

  const reader = lines();
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { value, done } = await reader.next();
        if (done) controller.close();
        else controller.enqueue(encoder.encode(value));
      } catch (err) {
        // Breaks the download off, so half a file is never taken for a whole one.
        console.error("[export] payments:", err);
        controller.error(new Error("export failed"));
      }
    },
    cancel: () => void reader.return(undefined),
  });
  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${csvFilename("accounting", ctx.livemode)}"`,
      "Cache-Control": "no-store",
    },
  });
}
