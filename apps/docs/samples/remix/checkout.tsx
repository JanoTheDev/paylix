import { PaylixError } from "@paylix/sdk";
import { paylix } from "./paylix.server";
import { currentUser } from "../your-app";

export async function action() {
  const user = await currentUser(); // from your session, never from the form
  if (!user) return new Response("Sign in first", { status: 401 });

  try {
    const { checkoutUrl } = await paylix.createCheckout({
      productId: process.env.PAYLIX_PRODUCT_ID!,
      customerId: user.id,
      successUrl: `${process.env.APP_URL}/thanks`,
      cancelUrl: `${process.env.APP_URL}/checkout`,
    });
    return Response.redirect(checkoutUrl, 303);
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code);
    return new Response("Paying is not possible right now", { status: 502 });
  }
}

export default function Checkout() {
  return (
    <form method="post">
      <button type="submit">Buy</button>
    </form>
  );
}
