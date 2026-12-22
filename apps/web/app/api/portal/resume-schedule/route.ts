import { undoScheduledCancel } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Takes back a cancellation at the end of the period. */
export const POST = portalAction(undoScheduledCancel);
