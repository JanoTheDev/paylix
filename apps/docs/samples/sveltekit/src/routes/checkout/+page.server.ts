import { env } from "$env/dynamic/private";
import { PaylixError } from "@paylix/sdk";
import { fail, redirect } from "@sveltejs/kit";
import { paylix } from "../../lib/server/paylix";
import { currentUser, orders } from "../../lib/server/your-app";

export const actions = {
  default: async () => {
    const user = await currentUser(); // from your session, never from the form
    if (!user) return fail(401, { error: "Sign in first" });

    const order = await orders.create({ userId: user.id });
    let checkoutUrl: string;
    try {
      const checkout = await paylix.createCheckout({
        productId: env.PAYLIX_PRODUCT_ID!,
        customerId: user.id,
        successUrl: `${env.APP_URL}/thanks`,
        cancelUrl: `${env.APP_URL}/checkout`,
        metadata: { orderId: order.id },
      });
      await orders.saveCheckout(order.id, checkout.checkoutId);
      checkoutUrl = checkout.checkoutUrl;
    } catch (err) {
      if (!(err instanceof PaylixError)) throw err;
      console.error("Checkout failed:", err.code);
      return fail(502, { error: "Paying is not possible right now" });
    }
    // Outside the try: redirect works by throwing.
    redirect(303, checkoutUrl);
  },
};
