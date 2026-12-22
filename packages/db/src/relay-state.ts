import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import { checkoutSessions, couponRedemptions, coupons } from "./schema";

/**
 * Frees a checkout whose transaction reverted or can no longer land, and gives
 * its coupon use back. Only for the transaction the caller looked at: false
 * when the checkout has moved on since. Call it in a transaction.
 */
export async function releaseRelay(
  tx: Pick<Database, "update" | "delete">,
  sessionId: string,
  txHash: string,
): Promise<boolean> {
  const [released] = await tx
    .update(checkoutSessions)
    .set({
      relayTxHash: null,
      relayRawTx: null,
      relayedAt: null,
      relayInFlightAt: null,
      status: sql`(case when ${checkoutSessions.expiresAt} <= now() then 'expired' else 'viewed' end)::checkout_status`,
    })
    .where(
      and(
        eq(checkoutSessions.id, sessionId),
        eq(checkoutSessions.relayTxHash, txHash),
        eq(checkoutSessions.status, "relaying"),
      ),
    )
    .returning({ id: checkoutSessions.id });
  if (!released) return false;

  const returned = await tx
    .delete(couponRedemptions)
    .where(eq(couponRedemptions.checkoutSessionId, sessionId))
    .returning({ couponId: couponRedemptions.couponId });
  for (const { couponId } of returned) {
    await tx
      .update(coupons)
      .set({ redemptionCount: sql`greatest(${coupons.redemptionCount} - 1, 0)` })
      .where(eq(coupons.id, couponId));
  }
  return true;
}
