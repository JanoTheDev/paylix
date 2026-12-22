import { cancelSubscriptionSchema } from "@/lib/api-schemas/subscriptions";
import { cancelNow, scheduleCancel } from "@/lib/subscription-actions";
import { parseWith } from "../../../_shared/http";
import { merchantAction } from "../../_action";

/** Now (the default), or when the paid period is over. */
export const POST = merchantAction(
  {},
  async (access, id, body) => {
    const parsed = parseWith(cancelSubscriptionSchema, body);
    if (!parsed.ok) return parsed.response;
    if (parsed.data.when !== "period_end") return cancelNow(access, id);
    const result = await scheduleCancel(access, id);
    return result.ok ? { ok: true as const, cancelAt: result.sub.nextChargeDate } : result;
  },
  (result) =>
    "cancelAt" in result
      ? { success: true, cancelAtPeriodEnd: true, cancelAt: result.cancelAt }
      : { success: true, txHash: result.txHash },
);
