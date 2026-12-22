import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { apiRoute } from "@/lib/api-route";
import { db } from "@/lib/db";
import { canMailRequests, findRequest, queueRequestMail } from "@/lib/payment-requests";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { isUuid } from "../../../_shared/pagination";

const HOUR_MS = 60 * 60 * 1000;
const PER_HOUR = 3;

/** Mails an open bill, for the first time or again. */
export const POST = apiRoute<{ id: string }>({}, async (_request, caller, { id }) => {
  const found = isUuid(id) ? await findRequest(caller, id) : null;
  if (!found) return apiError("not_found", "Payment request not found", 404);
  const { bill } = found;
  if (bill.status !== "open") {
    return apiError("invalid_state", `This payment request is ${bill.status}.`, 409);
  }
  if (!bill.recipientEmail) {
    return apiError("missing_email", "This payment request has no mail address.", 400);
  }
  if (!(await canMailRequests(caller.organizationId))) {
    return apiError(
      "invalid_state",
      "Mails for payment requests are off, in your settings or on this server. Copy the link instead.",
      409,
    );
  }
  const limit = await checkRateLimitAsync(`payment-request-mail:${id}`, PER_HOUR, HOUR_MS);
  if (!limit.ok) {
    return apiError("rate_limited", "This bill was mailed several times already. Try again later.", 429);
  }
  await queueRequestMail(db, bill);
  return NextResponse.json({ ok: true });
});
