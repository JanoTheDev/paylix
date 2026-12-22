import { payments, refundRequests, refunds } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { isUuid } from "@/app/api/_shared/pagination";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { resolveActiveOrg } from "@/lib/require-active-org";

/** How the refunds of a payment stand now, for a page that may have been open for long. */
export interface RefundState {
  refundedCents: number;
  /** Transactions of the refunds that are recorded. */
  recorded: string[];
  openRequests: string[];
}

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await resolveActiveOrg();
  if (!ctx.ok) return ctx.response;
  const { id } = await params;
  const [payment] = isUuid(id)
    ? await db
        .select({ refundedCents: payments.refundedCents })
        .from(payments)
        .where(and(eq(payments.id, id), orgScope(payments, ctx)))
    : [];
  if (!payment) return apiError("not_found", "Payment not found", 404);
  const [done, open] = await Promise.all([
    db.select({ txHash: refunds.txHash }).from(refunds).where(eq(refunds.paymentId, id)),
    db
      .select({ id: refundRequests.id })
      .from(refundRequests)
      .where(and(eq(refundRequests.paymentId, id), eq(refundRequests.status, "pending"))),
  ]);
  const state: RefundState = {
    refundedCents: payment.refundedCents,
    recorded: done.map((row) => row.txHash),
    openRequests: open.map((row) => row.id),
  };
  return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
}
