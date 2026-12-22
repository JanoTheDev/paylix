import { and, eq, isNull, sql } from "drizzle-orm";
import type { Database } from "./client";
import { checkoutSessions, couponRedemptions, coupons, subscriptions } from "./schema";

/**
 * Frees a checkout whose transaction reverted or can no longer land, and gives
 * its coupon use and the subscription it was to replace back. Only for the transaction the caller looked at: false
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
      // Also when its time is over: the sweep closes it and tells the merchant.
      status: "viewed",
    })
    .where(
      and(
        eq(checkoutSessions.id, sessionId),
        eq(checkoutSessions.relayTxHash, txHash),
        eq(checkoutSessions.status, "relaying"),
      ),
    )
    .returning({ replaces: checkoutSessions.replacesSubscriptionId });
  if (!released) return false;

  if (released.replaces) {
    // It was held so that a renewal could not be charged next to this payment.
    // A charge that was sent meanwhile keeps its own hold.
    await tx
      .update(subscriptions)
      .set({ chargeLeaseUntil: null })
      .where(
        and(eq(subscriptions.id, released.replaces), isNull(subscriptions.lastChargeTxHash)),
      );
  }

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
