import { cancelNow } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Ends the subscription now, on the chain first. The customer signs and pays nothing. */
export const POST = portalAction(cancelNow, ({ txHash }) => ({ txHash }), { allowDeleted: true });
