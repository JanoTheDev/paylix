import { customers, payments, refundRequests } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";

const schema = z.object({
  reason: z.string().max(500).optional(),
});

export const POST = apiRoute<{ id: string }>(
  { roles: PRIVILEGED_ROLES },
  async (request, caller, { id }) => {
    const { organizationId, livemode, userId } = caller;
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = parseWith(schema, body.data ?? {});
    if (!parsed.ok) return parsed.response;
    if (!isUuid(id)) return apiError("not_found", "Pending request not found", 404);

    const declined = await db.transaction(async (tx) => {
      const [row] = await tx
        .update(refundRequests)
        .set({
          status: "declined",
          merchantReason: parsed.data.reason ?? null,
          decidedBy: userId,
          decidedAt: new Date(),
        })
        .where(
          and(
            eq(refundRequests.id, id),
            eq(refundRequests.status, "pending"),
            orgScope(refundRequests, caller),
          ),
        )
        .returning();
      if (!row) return null;

      const [about] = await tx
        .select({ customerId: customers.customerId, metadata: payments.metadata })
        .from(payments)
        .innerJoin(customers, eq(customers.id, payments.customerId))
        .where(eq(payments.id, row.paymentId));
      await enqueueWebhook(tx, {
        organizationId,
        livemode,
        event: "refund.declined",
        data: {
          refundRequestId: row.id,
          paymentId: row.paymentId,
          customerId: about?.customerId ?? null,
          amount: row.amount,
          merchantReason: row.merchantReason,
          metadata: about?.metadata ?? {},
        },
      });
      return row;
    });
    if (!declined) return apiError("not_found", "Pending request not found", 404);

    void recordAudit({
      organizationId,
      livemode,
      userId,
      apiKeyId: caller.apiKeyId,
      action: "refund_request.declined",
      resourceType: "refund_request",
      resourceId: id,
      details: { reason: parsed.data.reason ?? null },
      ipAddress: clientIp(request),
    });
    return NextResponse.json(declined);
  },
);
