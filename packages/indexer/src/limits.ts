import {
  type CheckoutSession,
  checkoutSessions,
  couponRedemptions,
  coupons,
  customers,
  paymentLinks,
  payments,
  subscriptions,
} from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { and, count, eq, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "./record-payment";

/**
 * Takes the checkout's place on its payment link and its use of a coupon, or
 * says why there is none left. A payment our server sent has both already; who
 * pays the contract directly has not, and must not get round the limits. The
 * same rules as apps/web/app/api/checkout/[id]/relay/store.ts, under the same
 * locks. Writes nothing when it answers with a reason.
 */
export async function takeLimits(
  tx: Tx,
  session: CheckoutSession,
  payer: string,
): Promise<string | null> {
  return (await linkProblem(tx, session)) ?? (await takeCoupon(tx, session, payer));
}

async function linkProblem(tx: Tx, session: CheckoutSession): Promise<string | null> {
  const { paymentLinkId } = session;
  // One that is being sent is counted already.
  if (!paymentLinkId || session.status === "relaying") return null;
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`payment_link:${paymentLinkId}`}, 0))`,
  );
  const [link] = await tx
    .select({ max: paymentLinks.maxRedemptions })
    .from(paymentLinks)
    .where(eq(paymentLinks.id, paymentLinkId));
  if (!link || link.max === null) return null;
  const [{ paid }] = await tx
    .select({ paid: count() })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.paymentLinkId, paymentLinkId),
        inArray(checkoutSessions.status, ["completed", "relaying"]),
      ),
    );
  return paid < link.max ? null : "The payment link was already used as often as it may be";
}

async function takeCoupon(
  tx: Tx,
  session: CheckoutSession,
  payer: string,
): Promise<string | null> {
  const couponId = session.appliedCouponId;
  if (!couponId) return null;
  const [taken] = await tx
    .select({ id: couponRedemptions.id })
    .from(couponRedemptions)
    .where(eq(couponRedemptions.checkoutSessionId, session.id))
    .limit(1);
  if (taken) {
    await announce(tx, session, couponId);
    return null;
  }
  // The relay has checked it, and the money has moved. It takes no use for a
  // discount that goes on from the subscription this one replaces.
  if (session.status === "relaying" || (await keepsCoupon(tx, session))) return null;

  const { organizationId, livemode } = session;
  const [coupon] = await tx
    .select()
    .from(coupons)
    .where(
      and(
        eq(coupons.id, couponId),
        eq(coupons.organizationId, organizationId),
        eq(coupons.livemode, livemode),
      ),
    )
    .for("update");
  if (!coupon?.isActive) return "The coupon is switched off";
  if (coupon.redeemBy && coupon.redeemBy <= new Date()) return "The coupon is over";
  if (coupon.maxRedemptions !== null && coupon.redemptionCount >= coupon.maxRedemptions) {
    return "The coupon was already used as often as it may be";
  }
  if (coupon.firstTimeCustomerOnly && (await hasPaidBefore(tx, session, payer))) {
    return "The coupon is for new customers only";
  }

  await tx
    .update(coupons)
    .set({ redemptionCount: sql`${coupons.redemptionCount} + 1` })
    .where(eq(coupons.id, couponId));
  await tx.insert(couponRedemptions).values({
    couponId,
    organizationId,
    checkoutSessionId: session.id,
    discountCents: session.discountCents ?? 0,
    discountAmount: session.discountAmount,
    cycleNumber: 0,
    livemode,
  });
  await announce(tx, session, couponId);
  return null;
}

async function keepsCoupon(tx: Tx, session: CheckoutSession): Promise<boolean> {
  if (!session.replacesSubscriptionId) return false;
  const [old] = await tx
    .select({ couponId: subscriptions.appliedCouponId, productId: subscriptions.productId })
    .from(subscriptions)
    .where(eq(subscriptions.id, session.replacesSubscriptionId));
  return old?.couponId === session.appliedCouponId && old?.productId === session.productId;
}

/** Only now, because a payment that was sent can still fail. */
async function announce(tx: Tx, session: CheckoutSession, couponId: string): Promise<void> {
  await enqueueWebhook(tx, {
    organizationId: session.organizationId,
    livemode: session.livemode,
    event: "coupon.redeemed",
    data: {
      couponId,
      checkoutSessionId: session.id,
      discountCents: session.discountCents ?? 0,
      amount: session.amount.toString(),
      subtotalAmount: session.subtotalAmount?.toString() ?? null,
      metadata: session.metadata ?? {},
    },
  });
}

async function hasPaidBefore(tx: Tx, session: CheckoutSession, payer: string): Promise<boolean> {
  const [paid] = await tx
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(customers, eq(payments.customerId, customers.id))
    .where(
      and(
        eq(payments.organizationId, session.organizationId),
        eq(payments.livemode, session.livemode),
        eq(payments.status, "confirmed"),
        or(
          sql`lower(${payments.fromAddress}) = lower(${payer})`,
          session.customerId ? eq(customers.customerId, session.customerId) : undefined,
          session.buyerEmail
            ? sql`lower(${customers.email}) = lower(${session.buyerEmail})`
            : undefined,
        ),
      ),
    )
    .limit(1);
  return !!paid;
}
