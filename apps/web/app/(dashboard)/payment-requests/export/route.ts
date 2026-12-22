import { NETWORKS } from "@paylix/config/networks";
import { customers, paymentRequests, payments } from "@paylix/db/schema";
import { and, desc, eq, gte, lt } from "drizzle-orm";
import { tokenDecimalsFor } from "@/app/api/_shared/token-scale";
import { fromNativeUnits } from "@/lib/amounts";
import { toCsvLine } from "@/lib/csv";
import { CSV_MAX_ROWS, csvFilename, csvResponse } from "@/lib/csv-response";
import { db } from "@/lib/db";
import { readDays } from "@/lib/list-page";
import { resolveActiveOrg } from "@/lib/require-active-org";
import { requestFilter } from "../filters";

const HEADER = [
  "created", "status", "name", "email", "customer", "lines", "subtotal", "tax", "total",
  "token", "network", "due", "mailed", "paid", "transaction", "id",
];

export async function GET(request: Request) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const params = new URL(request.url).searchParams;
  const { from, before } = readDays(params);
  const q = (params.get("q") ?? "").replaceAll("\0", "").trim().slice(0, 200);
  const rows = await db
    .select({ bill: paymentRequests, customerId: customers.customerId, txHash: payments.txHash })
    .from(paymentRequests)
    .leftJoin(customers, eq(customers.id, paymentRequests.customerId))
    .leftJoin(payments, eq(payments.id, paymentRequests.paymentId))
    .where(
      and(
        requestFilter(ctx, q, params.get("status")),
        from ? gte(paymentRequests.createdAt, from) : undefined,
        before ? lt(paymentRequests.createdAt, before) : undefined,
      ),
    )
    .orderBy(desc(paymentRequests.createdAt), desc(paymentRequests.id))
    .limit(CSV_MAX_ROWS);

  const lines = rows.map(({ bill, customerId, txHash }) => {
    const decimals = tokenDecimalsFor(bill.networkKey, bill.tokenSymbol) ?? 0;
    const money = (amount: bigint | null) => fromNativeUnits(amount ?? 0n, decimals);
    return toCsvLine([
      bill.createdAt,
      bill.status,
      bill.recipientName,
      bill.recipientEmail,
      customerId,
      bill.lines.map((line) => `${line.quantity} × ${line.description}`).join("; "),
      money(bill.subtotalAmount),
      money(bill.taxAmount),
      money(bill.amount),
      bill.tokenSymbol,
      Object.hasOwn(NETWORKS, bill.networkKey)
        ? NETWORKS[bill.networkKey as keyof typeof NETWORKS].displayLabel
        : bill.networkKey,
      bill.dueAt,
      bill.sentAt,
      bill.paidAt,
      txHash,
      bill.id,
    ]);
  });
  return csvResponse(
    toCsvLine(HEADER) + lines.join(""),
    csvFilename("payment-requests", ctx.livemode),
    rows.length,
  );
}
