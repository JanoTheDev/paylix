import { createHash, createHmac } from "node:crypto";

/**
 * The secret part of a bill's link. It is worked out from the bill's id, so
 * the web app can show the link again and the indexer can put it in a reminder,
 * while the database holds only a hash that opens nothing.
 */
export function paymentRequestToken(id: string, secret: string): string {
  return createHmac("sha256", secret).update(`payment-request.${id}`).digest("base64url");
}

export function hashPaymentRequestToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/**
 * The path of a bill, or null when the secret was changed since the bill was
 * made: the link that was sent then still works, but cannot be made again.
 */
export function paymentRequestPath(
  bill: { id: string; tokenHash: string },
  secret: string,
): string | null {
  const token = paymentRequestToken(bill.id, secret);
  return hashPaymentRequestToken(token) === bill.tokenHash ? `/r/${token}` : null;
}
