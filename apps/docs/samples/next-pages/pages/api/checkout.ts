import { PaylixError } from "@paylix/sdk";
import type { NextApiRequest, NextApiResponse } from "next";
import { paylix } from "../../lib/paylix";
import { currentUser, orders } from "../../lib/your-app";

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  if (req.method !== "POST") return res.status(405).end();
  const user = await currentUser(); // from your session, never from the request
  if (!user) return res.status(401).json({ error: "Sign in first" });

  const order = await orders.create({ userId: user.id });
  try {
    const { checkoutUrl, checkoutId } = await paylix.createCheckout({
      productId: process.env.PAYLIX_PRODUCT_ID!,
      customerId: user.id,
      successUrl: `${process.env.APP_URL}/thanks`,
      cancelUrl: `${process.env.APP_URL}/pricing`,
      metadata: { orderId: order.id },
    });
    await orders.saveCheckout(order.id, checkoutId);
    return res.redirect(303, checkoutUrl);
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code);
    return res.status(502).json({ error: "Paying is not possible right now" });
  }
}
