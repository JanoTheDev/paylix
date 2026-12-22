import { cancelTrial } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Ends a trial before the first charge. */
export const POST = merchantAction({}, cancelTrial, () => ({ ok: true }));
