import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { updatePaymentRequestSchema } from "@/lib/api-schemas/payment-requests";
import { recordAudit } from "@/lib/audit";
import { describeRequest, findRequest, updatePaymentRequest } from "@/lib/payment-requests";
import { clientIp } from "../../_shared/client-ip";
import { parseWith, readJsonBody } from "../../_shared/http";
import { isUuid } from "../../_shared/pagination";

const notFound = () => apiError("not_found", "Payment request not found", 404);

export const GET = apiRoute<{ id: string }>({ allowKey: true }, async (_request, caller, { id }) => {
  const found = isUuid(id) ? await findRequest(caller, id) : null;
  return found ? NextResponse.json(describeRequest(found.bill, found.customerId)) : notFound();
});

/** Only the dashboard edits; the SDK voids a bill and makes another. */
export const PATCH = apiRoute<{ id: string }>({}, async (request, caller, { id }) => {
  if (!isUuid(id)) return notFound();
  const body = await readJsonBody(request);
  if (!body.ok) return body.response;
  const parsed = parseWith(updatePaymentRequestSchema, body.data);
  if (!parsed.ok) return parsed.response;
  const changed = await updatePaymentRequest(caller, id, parsed.data);
  if (!changed.ok) return apiError(changed.code, changed.message, changed.status);
  void recordAudit({
    organizationId: caller.organizationId,
    livemode: caller.livemode,
    userId: caller.userId,
    action: "payment_request.updated",
    resourceType: "payment_request",
    resourceId: id,
    details: { amount: changed.bill.amount.toString(), tokenSymbol: changed.bill.tokenSymbol },
    ipAddress: clientIp(request),
  });
  return NextResponse.json(describeRequest(changed.bill, changed.customerId));
});
