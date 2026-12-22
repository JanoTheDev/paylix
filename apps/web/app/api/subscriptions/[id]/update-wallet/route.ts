import { updateWalletSchema } from "@/lib/api-schemas/subscriptions";
import { failure } from "@/lib/checkout-sessions";
import { findSubscription } from "@/lib/subscription-actions";
import { createChangeCheckout } from "@/lib/subscription-change";
import { parseWith } from "../../../_shared/http";
import { merchantAction } from "../../_action";

/**
 * A link where the customer signs the same plan with another wallet. Nothing
 * changes before they do. The link takes whichever wallet signs: `newWallet`
 * only catches a request that would change nothing.
 */
export const POST = merchantAction(
  {},
  async (access, id, body) => {
    const parsed = parseWith(updateWalletSchema, body);
    if (!parsed.ok) return parsed.response;
    const { newWallet, ...want } = parsed.data;
    const sub = await findSubscription(access, id);
    if (!sub) return failure("not_found", "Subscription not found", 404);
    if (newWallet.toLowerCase() === sub.subscriberAddress.toLowerCase()) {
      return failure("same_wallet", "This wallet already pays for the subscription.");
    }
    return createChangeCheckout(sub, want);
  },
  ({ url, session }) => ({ checkoutUrl: url, checkoutId: session.id }),
  201,
);
