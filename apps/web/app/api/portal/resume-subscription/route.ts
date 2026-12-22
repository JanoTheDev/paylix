import { resume } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Ends a pause the customer started. */
export const POST = portalAction(resume, () => ({ success: true }));
