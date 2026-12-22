import { and, eq, gt, inArray, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import {
  checkoutSessions,
  couponRedemptions,
  coupons,
  customers,
  paymentLinks,
  paymentRequests,
  payments,
  subscriptions,
  type CheckoutSession,
} from "@paylix/db/schema";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { orgScope } from "@/lib/org-scope";
import { paidThroughLink } from "@/lib/payment-links";
import type { SignedTransaction } from "@/lib/relayer";
import { findChangesBeingPaid, holdUnpaid, stillHeld } from "@/lib/subscription-change";
import { OPEN_STATUSES, type Tx } from "../edit-session";
import { checkExistingSubscription } from "./dedup";
import { chargeRunning, RelayError } from "./errors";
import { STALE_LOCK_MS } from "./lock";

/** Makes everybody who names the same thing wait for the end of `tx`. */
export async function holdLock(tx: Tx, name: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${name}, 0))`);
}

/**
 * Moves the checkout on, but only while this request still holds a fresh lock
 * and nothing else was sent for it. Throws otherwise.
 */
async function moveSession(
  tx: Tx,
  sessionId: string,
  lock: Date,
  patch: Partial<typeof checkoutSessions.$inferInsert>,
): Promise<void> {
  const [moved] = await tx
    .update(checkoutSessions)
    .set({ ...patch, relayInFlightAt: null })
    .where(
      and(
        eq(checkoutSessions.id, sessionId),
        inArray(checkoutSessions.status, [...OPEN_STATUSES]),
        isNull(checkoutSessions.relayTxHash),
        eq(checkoutSessions.relayInFlightAt, lock),
        gt(checkoutSessions.relayInFlightAt, new Date(Date.now() - STALE_LOCK_MS)),
      ),
    )
    .returning({ id: checkoutSessions.id });
  if (!moved) {
    throw new RelayError(
      "relay_in_flight",
      "Another payment for this checkout is being sent.",
      409,
    );
  }
}

/**
 * Stores the signed transaction and takes what it uses up, all or nothing.
 * Must be committed before the transaction is sent.
 */
export async function storeRelay(
  tx: Tx,
  session: CheckoutSession,
  lock: Date,
  buyer: string,
  signed: SignedTransaction,
  signedUntil: bigint,
): Promise<void> {
  if (session.type === "subscription") {
    await holdPlan(tx, session);
    // Before the check: what is held cannot become active any more.
    const oldId = session.replacesSubscriptionId;
    const held = oldId
      ? await stillHeld(tx, oldId, signedUntil)
      : await holdUnpaid(tx, session, buyer, signedUntil);
    if (!held) throw chargeRunning();
    // After the hold: a change that got there first is stored by now.
    if (!oldId && (await findChangesBeingPaid(tx, session, buyer)).length > 0) throw beingPaid();
    await requireNoSubscription(tx, session, buyer);
  }
  await takeLinkUse(tx, session);
  await takeCoupon(tx, session, buyer);
  await moveSession(tx, session.id, lock, {
    status: "relaying",
    relayTxHash: signed.hash,
    relayRawTx: signed.raw,
    relayedAt: new Date(),
  });
  await takeBill(tx, session);
}

/** Makes everybody who starts this plan wait for the end of `tx`. */
export const holdPlan = (tx: Tx, session: CheckoutSession) =>
  holdLock(tx, `plan:${session.organizationId}:${session.livemode}:${session.productId}`);

export const beingPaid = () =>
  new RelayError(
    "duplicate_subscription",
    "A payment for this plan is already on its way. Please wait a moment before you try again.",
    409,
  );

/** One subscription per buyer and plan, also when two checkouts are paid at once. */
export async function requireNoSubscription(
  tx: Tx,
  session: CheckoutSession,
  buyer: string,
): Promise<void> {
  await holdPlan(tx, session);
  const { exists, beingPaid: paid } = await checkExistingSubscription({
    organizationId: session.organizationId,
    livemode: session.livemode,
    productId: session.productId,
    buyerWallet: buyer,
    customerIdentifier: session.customerId,
    buyerEmail: null,
    intent: "subscription",
    namedByMerchant: !!session.customerId && !isPublicCheckout(session),
    replaces: session.replacesSubscriptionId,
    reader: tx,
  });
  if (paid) throw beingPaid();
  // Signing the same plan again adds no subscription, also for who has it twice.
  if (exists && !(await replacesSamePlan(tx, session))) {
    throw new RelayError(
      "duplicate_subscription",
      "This customer already has an active or trialing subscription for this product.",
      409,
    );
  }
}

async function replacesSamePlan(
  tx: Tx,
  { replacesSubscriptionId, productId }: CheckoutSession,
): Promise<boolean> {
  if (!replacesSubscriptionId) return false;
  const [old] = await tx
    .select({ productId: subscriptions.productId })
    .from(subscriptions)
    .where(
      and(
        eq(subscriptions.id, replacesSubscriptionId),
        // Another purchase may have ended it since the change was planned.
        isNull(subscriptions.cancelRequestedAt),
        notInArray(subscriptions.status, ["cancelled", "expired"]),
      ),
    )
    .for("update");
  return old?.productId === productId;
}

/** A bill is paid once, for what it says now, however many checkouts are open for it. */
async function takeBill(tx: Tx, session: CheckoutSession): Promise<void> {
  if (!session.paymentRequestId) return;
  const [bill] = await tx
    .select()
    .from(paymentRequests)
    .where(eq(paymentRequests.id, session.paymentRequestId))
    .for("update");
  if (
    bill?.status !== "open" ||
    bill.amount !== session.amount ||
    bill.networkKey !== session.networkKey ||
    bill.tokenSymbol !== session.tokenSymbol
  ) {
    throw new RelayError(
      "invalid_state",
      "This bill was paid, changed or withdrawn. Open its link again.",
      409,
    );
  }
  // Read after the lock, so a payment from another tab is visible here.
  const [other] = await tx
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.paymentRequestId, session.paymentRequestId),
        eq(checkoutSessions.status, "relaying"),
        ne(checkoutSessions.id, session.id),
      ),
    )
    .limit(1);
  if (other) {
    throw new RelayError("invalid_state", "This bill is being paid in another window.", 409);
  }
}

/** The same payment, signed again because its nonce was taken. */
export async function replaceRelay(
  tx: Tx,
  sessionId: string,
  previousHash: string,
  signed: SignedTransaction,
): Promise<void> {
  const [replaced] = await tx
    .update(checkoutSessions)
    .set({ relayTxHash: signed.hash, relayRawTx: signed.raw, relayedAt: new Date() })
    .where(
      and(eq(checkoutSessions.id, sessionId), eq(checkoutSessions.relayTxHash, previousHash)),
    )
    .returning({ id: checkoutSessions.id });
  if (!replaced) throw new Error(`Checkout ${sessionId} moved on while it was being sent`);
}

/** A trial needs no transaction: the checkout is done. */
export async function completeTrialSession(
  tx: Tx,
  session: CheckoutSession,
  lock: Date,
  buyer: string,
  subscriptionId: string,
): Promise<void> {
  await takeLinkUse(tx, session);
  await takeCoupon(tx, session, buyer, subscriptionId);
  await moveSession(tx, session.id, lock, {
    status: "completed",
    completedAt: new Date(),
    subscriptionId,
  });
}

/** A limited link counts its paid checkouts, so two buyers must not count at once. */
async function takeLinkUse(tx: Tx, session: CheckoutSession): Promise<void> {
  if (!session.paymentLinkId) return;
  await holdLock(tx, `payment_link:${session.paymentLinkId}`);
  const [room] = await tx
    .select({ id: paymentLinks.id })
    .from(paymentLinks)
    .where(
      and(
        eq(paymentLinks.id, session.paymentLinkId),
        or(
          isNull(paymentLinks.maxRedemptions),
          sql`${paidThroughLink} < ${paymentLinks.maxRedemptions}`,
        ),
      ),
    );
  if (!room) {
    throw new RelayError("link_exhausted", "This payment link has been used up.", 409);
  }
}

/**
 * Uses the checkout's coupon once. The limit is part of the UPDATE, so it
 * holds however many buyers pay in the same moment. `releaseRelay` gives the
 * use back when the payment fails.
 */
async function takeCoupon(
  tx: Tx,
  session: CheckoutSession,
  buyer: string,
  subscriptionId?: string,
): Promise<void> {
  const couponId = session.appliedCouponId;
  if (!couponId) return;
  const scope = { organizationId: session.organizationId, livemode: session.livemode };

  const [coupon] = await tx
    .update(coupons)
    .set({ redemptionCount: sql`${coupons.redemptionCount} + 1` })
    .where(
      and(
        eq(coupons.id, couponId),
        orgScope(coupons, scope),
        eq(coupons.isActive, true),
        or(isNull(coupons.redeemBy), gt(coupons.redeemBy, new Date())),
        or(
          isNull(coupons.maxRedemptions),
          sql`${coupons.redemptionCount} < ${coupons.maxRedemptions}`,
        ),
      ),
    )
    .returning({ firstTimeCustomerOnly: coupons.firstTimeCustomerOnly });
  if (!coupon) {
    throw new RelayError(
      "coupon_exhausted",
      "The coupon is no longer valid. Remove it to continue at the normal price.",
      409,
    );
  }
  if (coupon.firstTimeCustomerOnly && (await hasPaidBefore(tx, session, buyer))) {
    throw new RelayError(
      "coupon_invalid",
      "This coupon is for new customers only. Remove it to continue at the normal price.",
      409,
    );
  }

  const discountCents = session.discountCents ?? 0;
  await tx.insert(couponRedemptions).values({
    couponId,
    organizationId: session.organizationId,
    checkoutSessionId: session.id,
    subscriptionId,
    discountCents,
    discountAmount: session.discountAmount,
    cycleNumber: 0,
    livemode: session.livemode,
  });
  // A payment can still fail: the indexer tells the merchant when it is confirmed.
  if (!subscriptionId) return;
  await enqueueWebhook(tx, {
    ...scope,
    event: "coupon.redeemed",
    data: {
      couponId,
      checkoutSessionId: session.id,
      discountCents,
      amount: session.amount.toString(),
      subtotalAmount: session.subtotalAmount?.toString() ?? null,
      metadata: session.metadata ?? {},
    },
  });
}

async function hasPaidBefore(
  tx: Tx,
  session: CheckoutSession,
  buyer: string,
): Promise<boolean> {
  const [paid] = await tx
    .select({ id: payments.id })
    .from(payments)
    .innerJoin(customers, eq(payments.customerId, customers.id))
    .where(
      and(
        orgScope(payments, session),
        eq(payments.status, "confirmed"),
        or(
          sql`lower(${payments.fromAddress}) = lower(${buyer})`,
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
