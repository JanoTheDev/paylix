import { PaylixError } from "@paylix/sdk";
import { paylix } from "../../../lib/paylix";
import { currentUser, orders } from "../../../lib/your-app";

export async function POST() {
  // Who is buying comes from your session, never from the browser's request.
  const user = await currentUser();
  if (!user) return new Response("Sign in first", { status: 401 });

  const order = await orders.create({ userId: user.id });
  try {
    const { checkoutUrl, checkoutId } = await paylix.createCheckout(
      {
        productId: process.env.PAYLIX_PRODUCT_ID!,
        customerId: user.id,
        successUrl: `${process.env.APP_URL}/thanks`,
        cancelUrl: `${process.env.APP_URL}/pricing`,
        metadata: { orderId: order.id },
      },
      { idempotencyKey: `order-${order.id}` },
    );
    await orders.saveCheckout(order.id, checkoutId);
    return Response.redirect(checkoutUrl, 303);
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code, err.requestId);
    return new Response("Paying is not possible right now. Try again in a minute.", { status: 502 });
  }
}
