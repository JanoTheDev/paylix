import { undoScheduledCancel } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Takes back a cancellation at the end of the period. */
export const POST = merchantAction({}, undoScheduledCancel);
