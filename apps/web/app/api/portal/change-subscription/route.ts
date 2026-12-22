import { NextResponse } from "next/server";
import { isUuid } from "@/app/api/_shared/pagination";
import { failure } from "@/lib/checkout-sessions";
import { apiError } from "@/lib/api-error";
import { requirePortalCustomer } from "@/lib/portal-auth";
import { findSubscription } from "@/lib/subscription-actions";
import { createChangeCheckout, listOtherPlans } from "@/lib/subscription-change";
import { customerAccess, portalAction } from "../_action";

/** The plans the customer can move to. */
export async function GET(request: Request) {
  const params = Object.fromEntries(new URL(request.url).searchParams);
  const portal = await requirePortalCustomer(request, params);
  if (!portal.ok) return portal.response;
  const access = customerAccess(request, portal.customer);
  const sub = await findSubscription(access, params.subscriptionId ?? "");
  if (!sub) return apiError("not_found", "Subscription not found", 404);
  const plans = await listOtherPlans(sub);
  return NextResponse.json({
    plans: plans.map((plan) => ({ ...plan, amount: plan.amount.toString() })),
  });
}

/**
 * Another plan with `productId`. Without it the same plan is signed again, with
 * any wallet: to change the wallet, or to pay after a failed payment.
 */
export const POST = portalAction(
  async (access, subscriptionId, body, customer) => {
    const sub = await findSubscription(access, subscriptionId);
    if (!sub) return failure("not_found", "Subscription not found", 404);
    let productId: string | undefined;
    if (body.productId !== undefined) {
      // Only what the portal offers: a shop also has plans it does not show.
      const plans = isUuid(String(body.productId)) ? await listOtherPlans(sub) : [];
      productId = plans.find((plan) => plan.id === body.productId)?.id;
      if (!productId) return failure("not_found", "This plan is not available.", 404);
    }
    const back = `${process.env.BETTER_AUTH_URL || "http://localhost:3000"}/portal/${customer.id}`;
    return createChangeCheckout(sub, { productId, successUrl: back, cancelUrl: back });
  },
  ({ url }) => ({ checkoutUrl: url }),
);
