import { paylix } from "./paylix";
import { orders } from "./your-app";

/** Anyone can open the address of a success page, so ask Paylix. */
export async function isPaid(userId: string): Promise<boolean> {
  const order = await orders.latestFor(userId);
  if (!order?.checkoutId) return false;
  const { status } = await paylix.getCheckout(order.checkoutId);
  return status === "completed";
}
