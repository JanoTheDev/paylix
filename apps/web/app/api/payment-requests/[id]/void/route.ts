import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { recordAudit } from "@/lib/audit";
import { withIdempotency } from "@/lib/idempotency";
import { describeRequest, voidPaymentRequest } from "@/lib/payment-requests";
import { clientIp } from "../../../_shared/client-ip";
import { isUuid } from "../../../_shared/pagination";

export const POST = apiRoute<{ id: string }>({ allowKey: true }, async (request, caller, { id }) => {
  if (!isUuid(id)) return apiError("not_found", "Payment request not found", 404);
  return withIdempotency(request, caller, async () => {
    const done = await voidPaymentRequest(caller, id);
    if (!done.ok) return apiError(done.code, done.message, done.status);
    void recordAudit({
      organizationId: caller.organizationId,
      livemode: caller.livemode,
      userId: caller.userId,
      apiKeyId: caller.apiKeyId,
      action: "payment_request.voided",
      resourceType: "payment_request",
      resourceId: id,
      ipAddress: clientIp(request),
    });
    return NextResponse.json(describeRequest(done.bill, done.customerId));
  });
});
