import { changePlanSchema } from "@/lib/api-schemas/subscriptions";
import { failure } from "@/lib/checkout-sessions";
import { findSubscription } from "@/lib/subscription-actions";
import { createChangeCheckout } from "@/lib/subscription-change";
import { parseWith } from "../../../_shared/http";
import { merchantAction } from "../../_action";

/** A link where the customer signs for another product. */
export const POST = merchantAction(
  {},
  async (access, id, body) => {
    const parsed = parseWith(changePlanSchema, body);
    if (!parsed.ok) return parsed.response;
    const { networkKey, tokenSymbol, ...want } = parsed.data;
    if (!networkKey !== !tokenSymbol) {
      return failure("invalid_request", "Give both networkKey and tokenSymbol, or neither.");
    }
    const sub = await findSubscription(access, id);
    if (!sub) return failure("not_found", "Subscription not found", 404);
    return createChangeCheckout(sub, {
      ...want,
      currency: networkKey && tokenSymbol ? { networkKey, tokenSymbol } : undefined,
    });
  },
  ({ url, session }) => ({ checkoutUrl: url, checkoutId: session.id }),
  201,
);
