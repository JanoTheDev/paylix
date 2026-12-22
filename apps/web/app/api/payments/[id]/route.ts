import { customers, payments } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { metadataSchema } from "@/lib/api-schemas/shared";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { parseWith, readJsonBody } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";
import { paymentMetadata } from "../metadata";

const patchSchema = z.object({ metadata: metadataSchema });

const notFound = () => apiError("not_found", "Payment not found", 404);

export const PATCH = apiRoute<{ id: string }>({}, async (request, caller, { id }) => {
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(patchSchema, body.data);
  if (!parsed.ok) return parsed.response;
  if (!isUuid(id)) return notFound();

  const [updated] = await db
    .update(payments)
    .set({ metadata: parsed.data.metadata })
    .where(and(eq(payments.id, id), orgScope(payments, caller)))
    .returning();
  if (!updated) return notFound();
  // JSON has no bigint; the column is set on some chains only.
  return NextResponse.json({
    payment: { ...updated, amountSats: updated.amountSats?.toString() ?? null },
  });
});

export const GET = apiRoute<{ id: string }>(
  { allowKey: true },
  async (_request, caller, { id }) => {
    if (!isUuid(id)) return notFound();
    const [row] = await db
      .select({
        id: payments.id,
        amount: payments.amount,
        fee: payments.fee,
        status: payments.status,
        txHash: payments.txHash,
        chain: payments.chain,
        token: payments.token,
        fromAddress: payments.fromAddress,
        toAddress: payments.toAddress,
        refundedCents: payments.refundedCents,
        createdAt: payments.createdAt,
        productId: payments.productId,
        customerId: customers.customerId,
        metadata: paymentMetadata,
        livemode: payments.livemode,
      })
      .from(payments)
      .innerJoin(customers, eq(payments.customerId, customers.id))
      .where(and(eq(payments.id, id), orgScope(payments, caller)));
    if (!row) return notFound();
    return NextResponse.json({
      verified: row.status === "confirmed" && !!row.txHash,
      ...row,
    });
  },
);
