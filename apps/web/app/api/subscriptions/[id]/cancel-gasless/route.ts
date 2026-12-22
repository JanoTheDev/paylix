import { cancelNow } from "@/lib/subscription-actions";
import { merchantAction } from "../../_action";

/** Ends the subscription now. The server pays the gas; nobody has to sign. */
export const POST = merchantAction({}, cancelNow, ({ txHash }) => ({ txHash }));
