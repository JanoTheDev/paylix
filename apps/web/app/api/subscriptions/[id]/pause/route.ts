import { pause } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Stops charging until the merchant resumes it. */
export const POST = merchantAction({}, pause);
