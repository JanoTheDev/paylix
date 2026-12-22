import { findSubscription, payNow, retryTrial } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Takes a failed payment again, after the customer has added money. */
export const POST = portalAction(async (access, id) => {
  const sub = await findSubscription(access, id);
  return sub?.status === "trial_conversion_failed" ? retryTrial(access, id) : payNow(access, id);
});
