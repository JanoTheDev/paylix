import { PRIVILEGED_ROLES } from "@/lib/require-active-org";
import { giveFreePeriod } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Gives one period for free: a decision about revenue, so not for every member. */
export const POST = merchantAction(
  { roles: PRIVILEGED_ROLES },
  giveFreePeriod,
  ({ paymentId, sub }) => ({ success: true, paymentId, nextChargeDate: sub.nextChargeDate }),
);
