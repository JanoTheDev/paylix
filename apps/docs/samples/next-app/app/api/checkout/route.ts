import { PaylixError } from "@paylix/sdk";
import { NextResponse } from "next/server";
import { paylix } from "../../../lib/paylix";
import { currentUser } from "../../../../your-app";

export async function POST() {
  const user = await currentUser(); // from your session, never from the request
  if (!user) return NextResponse.json({ error: "Sign in first" }, { status: 401 });

  try {
    const { checkoutUrl } = await paylix.createCheckout({
      productId: process.env.PAYLIX_PRODUCT_ID!,
      customerId: user.id,
      successUrl: `${process.env.APP_URL}/thanks`,
      cancelUrl: `${process.env.APP_URL}/pricing`,
    });
    return NextResponse.redirect(checkoutUrl, 303);
  } catch (err) {
    if (!(err instanceof PaylixError)) throw err;
    console.error("Checkout failed:", err.code);
    return NextResponse.json({ error: "Paying is not possible right now" }, { status: 502 });
  }
}
