import { NextResponse } from "next/server";
import { apiRoute } from "@/lib/api-route";
import { refundPaymentSchema } from "@/lib/api-schemas/payments";
import { withIdempotency } from "@/lib/idempotency";
import { recordRefund } from "@/lib/record-refund";
import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { clientIp } from "../../../_shared/client-ip";
import { parseJsonBody, parseWith } from "../../../_shared/http";

export const POST = apiRoute<{ id: string }>(
  { allowKey: true, roles: PRIVILEGED_ROLES },
  (request, caller, { id }) =>
    withIdempotency(request, caller, async (rawBody) => {
      const body = parseJsonBody(rawBody);
      if (!body.ok) return body.response;
      const parsed = parseWith(refundPaymentSchema, body.data);
      if (!parsed.ok) return parsed.response;

      const result = await recordRefund({
        caller,
        paymentId: id,
        amount: parsed.data.amount,
        reason: parsed.data.reason ?? null,
        txHash: parsed.data.txHash,
        ipAddress: clientIp(request),
      });
      if (!result.ok) return result.response;
      return NextResponse.json(result.refund, { status: 201 });
    }),
);
