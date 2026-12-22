import { refundRequests } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { z } from "zod/v4";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { evmTxHashSchema } from "@/lib/api-schemas/shared";
import { db } from "@/lib/db";
import { orgScope } from "@/lib/org-scope";
import { recordRefund } from "@/lib/record-refund";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";

const schema = z.object({ txHash: evmTxHashSchema });

/** Takes the merchant's transfer to the buyer, records the refund and approves the request. */
export const POST = apiRoute<{ id: string }>(
  { roles: PRIVILEGED_ROLES },
  async (request, caller, { id }) => {
    const body = await readJsonBody(request);
    if (!body.ok) return body.response;
    const parsed = parseWith(schema, body.data);
    if (!parsed.ok) return parsed.response;

    const [pending] = isUuid(id)
      ? await db
          .select()
          .from(refundRequests)
          .where(
            and(
              eq(refundRequests.id, id),
              eq(refundRequests.status, "pending"),
              orgScope(refundRequests, caller),
            ),
          )
          .limit(1)
      : [];
    if (!pending) return apiError("not_found", "Pending request not found", 404);

    const result = await recordRefund({
      caller,
      paymentId: pending.paymentId,
      amount: pending.amount,
      reason: pending.reason ?? "Customer refund request",
      txHash: parsed.data.txHash,
      refundRequestId: id,
      ipAddress: clientIp(request),
    });
    if (!result.ok) return result.response;
    return NextResponse.json({ success: true, refundId: result.refund.id });
  },
);
