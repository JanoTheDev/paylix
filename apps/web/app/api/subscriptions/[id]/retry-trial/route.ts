import { retryTrial } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Tries the first charge of a failed trial again. */
export const POST = merchantAction({}, retryTrial, () => ({ ok: true }));
