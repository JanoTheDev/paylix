import { env } from "$env/dynamic/private";
import { PaylixError } from "@paylix/sdk";
import { fail, redirect } from "@sveltejs/kit";
import { paylix } from "../lib/paylix";
import { currentUser } from "../../your-app";

export const actions = {
  default: async () => {
    const user = await currentUser(); // from your session, never from the form
    if (!user) return fail(401, { error: "Sign in first" });

    let checkoutUrl: string;
    try {
      ({ checkoutUrl } = await paylix.createCheckout({
        productId: env.PAYLIX_PRODUCT_ID!,
        customerId: user.id,
        successUrl: `${env.APP_URL}/thanks`,
        cancelUrl: `${env.APP_URL}/checkout`,
      }));
    } catch (err) {
      if (!(err instanceof PaylixError)) throw err;
      console.error("Checkout failed:", err.code);
      return fail(502, { error: "Paying is not possible right now" });
    }
    // Outside the try: redirect works by throwing.
    redirect(303, checkoutUrl);
  },
};
