import type { CheckoutSession } from "./schema";

/**
 * Can somebody the merchant never met hold this checkout's key? A payment link
 * and the link of a bill are passed on, and anybody with an old id can restart
 * a checkout. Such a session may pay for the customer it names, but it neither
 * changes that customer nor shows them.
 */
export function isPublicCheckout(
  session: Pick<CheckoutSession, "paymentLinkId" | "paymentRequestId" | "restartedFrom">,
): boolean {
  return !!(session.paymentLinkId || session.paymentRequestId || session.restartedFrom);
}
