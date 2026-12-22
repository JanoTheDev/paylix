import { resume } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Ends a pause the merchant started. */
export const POST = merchantAction({}, resume);
