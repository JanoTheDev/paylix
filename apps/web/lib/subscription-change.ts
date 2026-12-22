import { type NetworkKey, getToken } from "@paylix/config/networks";
import {
  type CheckoutSession,
  type Customer,
  customers,
  productPrices,
  products,
  type Subscription,
  subscriptions,
} from "@paylix/db/schema";
import { and, eq, isNull, lte, or } from "drizzle-orm";
import { cancelOnChain } from "./cancel-on-chain";
import {
  type CheckoutFailure,
  createCheckoutSession,
  type CreateCheckoutSessionResult,
  failure,
} from "./checkout-sessions";
import { db } from "./db";
import { emitSubscriptionEvent } from "./subscription-events";

/**
 * Another plan, another wallet, or a new signature after a failed payment: the
 * contract cannot change a running subscription, so the customer signs a new
 * one that takes over from the old one.
 *
 * What is paid for is kept: the new one is stored like a trial that ends with
 * the paid period, and the old one is cancelled at once. After a failed
 * payment there is no such period, and the new one is charged right away.
 */

const TTL_MS = 24 * 60 * 60 * 1000;
/** Closer to the renewal than this, both could be charged. */
const RENEWAL_GUARD_MS = 10 * 60 * 1000;

export interface PlannedChange {
  old: Subscription;
  /** When the new subscription is charged first; null for right away. */
  startsAt: Date | null;
}

function plan(old: Subscription): ({ ok: true } & PlannedChange) | CheckoutFailure {
  if (old.isGift) return failure("invalid_status", "A gifted subscription cannot be changed.", 409);
  if (old.cancelRequestedAt || ["cancelled", "expired"].includes(old.status)) {
    return failure("invalid_status", "This subscription has ended. Please subscribe again.", 409);
  }
  if (old.status === "paused") {
    return failure("invalid_status", "Resume the subscription before you change it.", 409);
  }
  if (old.lastChargeTxHash || old.trialConversionSubmittedAt) {
    return failure("invalid_state", "A payment is being taken right now. Try again in a few minutes.", 409);
  }
  if (old.status === "past_due" || old.status === "trial_conversion_failed") {
    return { ok: true, old, startsAt: null };
  }
  const startsAt = old.status === "trialing" ? old.trialEndsAt : old.nextChargeDate;
  if (!startsAt || startsAt.getTime() < Date.now() + RENEWAL_GUARD_MS) {
    return failure("invalid_state", "This subscription is being renewed right now. Try again in a few minutes.", 409);
  }
  return { ok: true, old, startsAt };
}

/** The change a checkout stands for, as it would happen now; null for a normal checkout. */
export async function loadChange(
  session: Pick<CheckoutSession, "replacesSubscriptionId">,
): Promise<({ ok: true } & PlannedChange) | CheckoutFailure | null> {
  if (!session.replacesSubscriptionId) return null;
  const [old] = await db
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.id, session.replacesSubscriptionId));
  return old ? plan(old) : failure("invalid_status", "This subscription has ended.", 409);
}

/** The checkout where the customer signs the new subscription. */
export async function createChangeCheckout(
  old: Subscription,
  want: {
    /** The same product when left out. */
    productId?: string;
    currency?: { networkKey: string; tokenSymbol: string };
    successUrl?: string | null;
    cancelUrl?: string | null;
  } = {},
): Promise<CreateCheckoutSessionResult> {
  const planned = plan(old);
  if (!planned.ok) return planned;
  const productId = want.productId ?? old.productId;

  let currency = want.currency;
  if (!currency) {
    const [samePrice] = await db
      .select({ id: productPrices.id })
      .from(productPrices)
      .where(
        and(
          eq(productPrices.productId, productId),
          eq(productPrices.networkKey, old.networkKey),
          eq(productPrices.tokenSymbol, old.tokenSymbol),
          eq(productPrices.isActive, true),
        ),
      );
    if (samePrice) currency = { networkKey: old.networkKey, tokenSymbol: old.tokenSymbol };
  }
  const [customer] = await db.select().from(customers).where(eq(customers.id, old.customerId));
  const sameProduct = productId === old.productId;
  const made = await createCheckoutSession({
    organizationId: old.organizationId,
    livemode: old.livemode,
    productId,
    type: "subscription",
    currency: currency ?? "first",
    ttlMs: TTL_MS,
    customerId: customer.customerId,
    quantity: sameProduct ? old.quantity : undefined,
    couponId: sameProduct ? old.appliedCouponId : null,
    buyer: { country: customer.country, taxId: customer.taxId },
    metadata: old.metadata ?? {},
    successUrl: want.successUrl,
    cancelUrl: want.cancelUrl,
    replacesSubscriptionId: old.id,
  });
  if (!made.ok || !planned.startsAt) return made;
  const { networkKey, tokenSymbol } = made.session;
  // Only such a signature can be kept until the paid period is over.
  if (getToken(networkKey as NetworkKey, tokenSymbol as string).signatureScheme !== "eip2612") {
    return failure(
      "not_supported",
      `A subscription in ${tokenSymbol} cannot be changed while it runs. Cancel it at the end of the period and subscribe again.`,
      409,
    );
  }
  return made;
}

/** Plans the customer can move to: what the shop sells now, in a coin that can wait. */
export async function listOtherPlans(old: Subscription) {
  const rows = await db
    .select({
      id: products.id,
      name: products.name,
      description: products.description,
      billingInterval: products.billingInterval,
      amount: productPrices.amount,
      networkKey: productPrices.networkKey,
      tokenSymbol: productPrices.tokenSymbol,
    })
    .from(products)
    .innerJoin(productPrices, eq(productPrices.productId, products.id))
    .where(
      and(
        eq(products.organizationId, old.organizationId),
        eq(products.livemode, old.livemode),
        eq(products.type, "subscription"),
        eq(products.isActive, true),
        eq(products.isInternal, false),
        eq(productPrices.isActive, true),
        eq(productPrices.networkKey, old.networkKey),
        eq(productPrices.tokenSymbol, old.tokenSymbol),
      ),
    )
    .orderBy(productPrices.amount)
    .limit(50);
  return rows.filter((row) => row.id !== old.productId);
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Stops the old subscription, in the transaction that stores the new one. From
 * here on nothing charges it; `finishChange` then ends it on the chain. Throws
 * nothing: a failure means the old one has changed since it was looked at.
 */
export async function takeOver(
  tx: Tx,
  change: PlannedChange,
  next: Subscription,
  customer: Pick<Customer, "customerId">,
): Promise<CheckoutFailure | null> {
  const [old] = await tx
    .select()
    .from(subscriptions)
    .where(eq(subscriptions.id, change.old.id))
    .for("update");
  const now = plan(old);
  if (!now.ok) return now;
  if (now.startsAt?.getTime() !== change.startsAt?.getTime()) {
    return failure("invalid_state", "The subscription has just been renewed. Please sign again.", 409);
  }
  const date = new Date();
  await tx
    .update(subscriptions)
    .set(
      old.onChainId
        ? { cancelRequestedAt: date }
        : { status: "cancelled", cancelledAt: date, pendingPermitSignature: null },
    )
    .where(eq(subscriptions.id, old.id));
  await emitSubscriptionEvent(tx, next, "subscription.changed", {
    previousSubscriptionId: old.id,
    customerId: customer.customerId,
    previousProductId: old.productId,
    previousSubscriberAddress: old.subscriberAddress,
    nextChargeDate: change.startsAt?.toISOString() ?? null,
  });
  return null;
}

/** Never fails the change: the keeper cancels what could not be cancelled now. */
export async function finishChange(change: PlannedChange): Promise<void> {
  const [old] = await db.select().from(subscriptions).where(eq(subscriptions.id, change.old.id));
  if (old?.cancelRequestedAt) await cancelOnChain(old);
}

/**
 * Keeps the keeper away from the old subscription while the payment for the
 * new one is on its way: money that arrives in between must not pay both.
 * Null when a charge is running already.
 */
export async function holdOldCharge(change: PlannedChange): Promise<Date | null> {
  const until = new Date(Date.now() + RENEWAL_GUARD_MS);
  const held = await db
    .update(subscriptions)
    .set({ chargeLeaseUntil: until })
    .where(
      and(
        eq(subscriptions.id, change.old.id),
        isNull(subscriptions.lastChargeTxHash),
        isNull(subscriptions.trialConversionSubmittedAt),
        or(isNull(subscriptions.chargeLeaseUntil), lte(subscriptions.chargeLeaseUntil, new Date())),
      ),
    )
    .returning({ id: subscriptions.id });
  return held.length > 0 ? until : null;
}

/** When the new payment was not sent after all. */
export async function releaseOldCharge(change: PlannedChange, until: Date): Promise<void> {
  await db
    .update(subscriptions)
    .set({ chargeLeaseUntil: null })
    .where(and(eq(subscriptions.id, change.old.id), eq(subscriptions.chargeLeaseUntil, until)));
}
