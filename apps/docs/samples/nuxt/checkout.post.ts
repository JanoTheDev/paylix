import { PaylixError } from "@paylix/sdk";
import { createError, defineEventHandler } from "h3";
import { paylix } from "./paylix";
import { currentUser } from "../your-app";

export default defineEventHandler(async () => {
  const user = await currentUser(); // from your session, never from the body
  if (!user) throw createError({ statusCode: 401, message: "Sign in first" });

  try {
    const { checkoutUrl } = await paylix.createCheckout({
      productId: process.env.PAYLIX_PRODUCT_ID!,
      customerId: user.id,
      successUrl: `${process.env.APP_URL}/thanks`,
      cancelUrl: `${process.env.APP_URL}/pricing`,
    });
    return { checkoutUrl };
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code);
    throw createError({ statusCode: 502, message: "Paying is not possible right now" });
  }
});
