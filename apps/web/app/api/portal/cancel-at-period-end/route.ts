import { scheduleCancel } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** The subscription ends when the paid period is over. */
export const POST = portalAction(
  scheduleCancel,
  ({ sub }) => ({ ok: true, cancelAt: sub.nextChargeDate }),
  { allowDeleted: true },
);
