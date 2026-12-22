import { pause } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Stops charging until the customer resumes it. */
export const POST = portalAction(pause, () => ({ success: true }));
