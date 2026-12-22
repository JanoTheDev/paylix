import { cancelTrial } from "@/lib/subscription-actions";
import { portalAction } from "../_action";

/** Ends a trial before the first charge. */
export const POST = portalAction(cancelTrial, undefined, { allowDeleted: true });
