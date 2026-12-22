import { payments, refundRequests } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, asc, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { requirePortalCustomer } from "@/lib/portal-auth";
import { parseWith, readJsonBody } from "../../_shared/http";

const schema = z.object({
  paymentId: z.string().uuid(),
  customerId: z.string(),
  token: z.string().optional(),
  amount: z.number().int().min(1),
  reason: z.string().trim().max(500).optional(),
});

/** Without who decided: that is the merchant's own staff. */
const shown = {
  id: refundRequests.id,
  paymentId: refundRequests.paymentId,
  amount: refundRequests.amount,
  reason: refundRequests.reason,
  status: refundRequests.status,
  merchantReason: refundRequests.merchantReason,
  decidedAt: refundRequests.decidedAt,
  createdAt: refundRequests.createdAt,
};

/** Asks the merchant for money back. They decide in the dashboard. */
export async function POST(request: Request) {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(schema, body.data);
  if (!parsed.ok) return parsed.response;
  const portal = await requirePortalCustomer(request, parsed.data);
  if (!portal.ok) return portal.response;
  const { customer } = portal;
  const { paymentId, amount, reason = null } = parsed.data;

  return db.transaction(async (tx) => {
    const [payment] = await tx
      .select()
      .from(payments)
      .where(and(eq(payments.id, paymentId), eq(payments.customerId, customer.id)))
      .for("update");
    if (!payment) return apiError("not_found", "Payment not found", 404);
    if (payment.status !== "confirmed") {
      return apiError("invalid_status", "Only confirmed payments can be refunded", 409);
    }
    if (payment.refundedCents + amount > payment.amount) {
      return apiError("over_refund", "This is more than what is left of the payment", 409);
    }
    const [row] = await tx
      .insert(refundRequests)
      .values({
        organizationId: payment.organizationId,
        livemode: payment.livemode,
        paymentId,
        customerId: customer.id,
        amount,
        reason,
      })
      // One open request per payment.
      .onConflictDoNothing()
      .returning(shown);
    if (!row) {
      return apiError("duplicate", "You have already asked for a refund of this payment", 409);
    }
    await enqueueWebhook(tx, {
      organizationId: payment.organizationId,
      livemode: payment.livemode,
      event: "refund.requested",
      data: {
        refundRequestId: row.id,
        paymentId,
        customerId: customer.customerId,
        amount,
        reason,
        metadata: payment.metadata ?? {},
      },
    });
    return NextResponse.json(row, { status: 201 });
  });
}

export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const portal = await requirePortalCustomer(request, params);
  if (!portal.ok) return portal.response;
  const rows = await db
    .select(shown)
    .from(refundRequests)
    .where(eq(refundRequests.customerId, portal.customer.id))
    .orderBy(asc(refundRequests.createdAt));
  return NextResponse.json(rows);
}
