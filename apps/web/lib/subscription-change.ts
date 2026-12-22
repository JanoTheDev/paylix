import { type NetworkKey, getToken } from "@paylix/config/networks";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import {
  type CheckoutSession,
  checkoutSessions,
  type Customer,
  customers,
  productPrices,
  products,
  type Subscription,
  subscriptions,
} from "@paylix/db/schema";
import { and, eq, inArray, isNotNull, isNull, lte, ne, not, or, sql } from "drizzle-orm";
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
/**
 * A payment can land in the last second of its signature, and the indexer reads
 * a block only once it is confirmed: minutes later, or about 20 for `finalized`.
 */
const SIGNATURE_MARGIN_MS = 30 * 60 * 1000;

type Reader = Pick<typeof db, "select">;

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
  // The stamp of the first charge stays on the row after it was taken.
  if (old.lastChargeTxHash || (old.trialConversionSubmittedAt && !old.onChainId)) {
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
  const sameProduct = productId === old.productId;
  // The same plan can be signed again after the shop has stopped selling it.
  if (!sameProduct) {
    const [product] = await db
      .select({ isActive: products.isActive })
      .from(products)
      .where(and(eq(products.id, productId), eq(products.organizationId, old.organizationId)));
    if (product && !product.isActive) return failure("product_inactive", "Product is inactive");
    if ((await otherPlansHeld(old)).has(productId)) {
      return failure("invalid_state", "This customer already has a subscription to that plan.", 409);
    }
  }

  const currency = want.currency ?? (await findCurrency(old, productId, planned.startsAt !== null));
  // Only such a signature can be kept until the paid period is over.
  if (planned.startsAt && currency && !canWait(currency)) {
    return failure(
      "not_supported",
      `A subscription in ${currency.tokenSymbol} cannot be changed while it runs. Cancel it at the end of the period and subscribe again.`,
      409,
    );
  }
  const [customer] = await db.select().from(customers).where(eq(customers.id, old.customerId));
  return createCheckoutSession({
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
}

interface Currency {
  networkKey: string;
  tokenSymbol: string;
}

function canWait({ networkKey, tokenSymbol }: Currency): boolean {
  try {
    return getToken(networkKey as NetworkKey, tokenSymbol).signatureScheme === "eip2612";
  } catch {
    return false;
  }
}

/** The coin they pay with now, or else one the plan has a price in. */
async function findCurrency(
  old: Subscription,
  productId: string,
  mustWait: boolean,
): Promise<Currency | undefined> {
  const prices = await db
    .select({ networkKey: productPrices.networkKey, tokenSymbol: productPrices.tokenSymbol })
    .from(productPrices)
    .where(and(eq(productPrices.productId, productId), eq(productPrices.isActive, true)));
  const same = prices.find(
    (p) => p.networkKey === old.networkKey && p.tokenSymbol === old.tokenSymbol,
  );
  if (same || !mustWait) return same;
  const onNetwork = prices.filter((p) => p.networkKey === old.networkKey);
  return onNetwork.find(canWait) ?? onNetwork[0];
}

/**
 * Anybody could start such a subscription in the customer's name, so it counts
 * for the wallet that signed it only.
 */
export const startedByAnybody = sql`exists (
  select 1 from ${checkoutSessions}
  where ${checkoutSessions.subscriptionId} = ${subscriptions.id}
    and ${checkoutSessions.customerId} is not null
    and (${checkoutSessions.paymentLinkId} is not null or ${checkoutSessions.restartedFrom} is not null)
)`;

/** The plans of this customer's other subscriptions: moving to one would charge it twice. */
async function otherPlansHeld(old: Subscription): Promise<Set<string>> {
  const rows = await db
    .select({ productId: subscriptions.productId })
    .from(subscriptions)
    .innerJoin(customers, eq(subscriptions.customerId, customers.id))
    .where(
      and(
        eq(subscriptions.customerId, old.customerId),
        or(
          not(startedByAnybody),
          sql`lower(${subscriptions.subscriberAddress}) in (lower(${old.subscriberAddress}), lower(${customers.walletAddress}))`,
        ),
        ne(subscriptions.id, old.id),
        inArray(subscriptions.status, [
          "trialing",
          "active",
          "paused",
          "past_due",
          "trial_conversion_failed",
        ]),
        isNull(subscriptions.cancelRequestedAt),
      ),
    );
  return new Set(rows.map((row) => row.productId));
}

/**
 * Plans the customer can move to: what the shop sells now and they do not have,
 * in a coin that can wait.
 */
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
  const held = (await otherPlansHeld(old)).add(old.productId);
  return rows.filter((row) => !held.has(row.id));
}

/**
 * The checkout as its coupon has to be counted: a discount the customer already
 * has on this plan goes on, so it is not redeemed again and its limits do not
 * matter. Typed again for another plan, it is a new use.
 */
export function withoutKeptCoupon(session: CheckoutSession, change: PlannedChange): CheckoutSession {
  const { appliedCouponId, productId } = change.old;
  return session.appliedCouponId === appliedCouponId && session.productId === productId
    ? { ...session, appliedCouponId: null }
    : session;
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
export async function holdOldCharge(
  change: PlannedChange,
  signedUntil: bigint,
): Promise<Date | null> {
  const until = heldUntil(signedUntil);
  const held = await db
    .update(subscriptions)
    .set({ chargeLeaseUntil: until })
    .where(
      and(
        eq(subscriptions.id, change.old.id),
        // A retry may have been paid since the change was planned.
        inArray(subscriptions.status, ["past_due", "trial_conversion_failed"]),
        isNull(subscriptions.cancelRequestedAt),
        isNull(subscriptions.lastChargeTxHash),
        or(isNotNull(subscriptions.onChainId), isNull(subscriptions.trialConversionSubmittedAt)),
        or(isNull(subscriptions.chargeLeaseUntil), lte(subscriptions.chargeLeaseUntil, new Date())),
      ),
    )
    .returning({ id: subscriptions.id });
  return held.length > 0 ? until : null;
}

const isUnpaid = and(
  inArray(subscriptions.status, ["past_due", "trial_conversion_failed"]),
  isNull(subscriptions.cancelRequestedAt),
);

/** For as long as the payment can land. `releaseRelay` ends it when it cannot any more. */
const heldUntil = (signedUntil: bigint) =>
  new Date(Number(signedUntil) * 1000 + SIGNATURE_MARGIN_MS);

/**
 * Whether the hold of `holdOldCharge` still stands: a normal purchase takes it
 * over. Locks the row, so that such a purchase sees this change once it is stored.
 */
export async function stillHeld(tx: Tx, oldId: string, signedUntil: bigint): Promise<boolean> {
  const [row] = await tx
    .select({ until: subscriptions.chargeLeaseUntil })
    .from(subscriptions)
    // It can have ended since, and a failed trial that ends keeps its hold.
    .where(and(eq(subscriptions.id, oldId), isUnpaid))
    .for("update");
  return row?.until?.getTime() === heldUntil(signedUntil).getTime();
}

/** The unpaid subscriptions that end once this buyer has paid for the plan again. */
function unpaidOf(reader: Reader, session: CheckoutSession, wallet: string) {
  const isPublic = isPublicCheckout(session);
  const theirs = reader
    .select({ id: customers.id })
    .from(customers)
    .where(
      and(
        eq(customers.organizationId, session.organizationId),
        eq(customers.livemode, session.livemode),
        eq(customers.customerId, session.customerId ?? `anon_${wallet}`),
        isPublic ? sql`lower(${customers.walletAddress}) = lower(${wallet})` : undefined,
      ),
    );
  return and(
    eq(subscriptions.organizationId, session.organizationId),
    eq(subscriptions.livemode, session.livemode),
    eq(subscriptions.productId, session.productId),
    isUnpaid,
    or(
      inArray(subscriptions.customerId, theirs),
      isPublic ? sql`lower(${subscriptions.subscriberAddress}) = lower(${wallet})` : undefined,
    ),
  );
}

/** Whether a payment by this buyer ends an unpaid subscription, which is held for it. */
export async function endsUnpaid(session: CheckoutSession, wallet: string): Promise<boolean> {
  const rows = await db
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(unpaidOf(db, session, wallet))
    .limit(1);
  return rows.length > 0;
}

/** The checkouts with a change on its way of what this one replaces or ends. */
export async function findChangesBeingPaid(
  reader: Reader,
  session: CheckoutSession,
  wallet: string,
): Promise<string[]> {
  const old = session.replacesSubscriptionId
    ? eq(checkoutSessions.replacesSubscriptionId, session.replacesSubscriptionId)
    : inArray(
        checkoutSessions.replacesSubscriptionId,
        reader
          .select({ id: subscriptions.id })
          .from(subscriptions)
          .where(unpaidOf(reader, session, wallet)),
      );
  const rows = await reader
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.organizationId, session.organizationId),
        eq(checkoutSessions.livemode, session.livemode),
        eq(checkoutSessions.status, "relaying"),
        old,
      ),
    );
  return rows.map(({ id }) => id);
}

/**
 * The same for a buyer who buys the plan again instead of changing it: holds
 * what the indexer ends once the payment is recorded (`unpaidOf` in
 * packages/indexer/src/handlers.ts). False when a charge has been sent already.
 *
 * A keeper that took the row but has sent nothing loses it here: it sends only
 * while its own lease stands.
 *
 * shortcut: a payment that fails leaves the hold until it runs out, at most an
 * hour and a half. Store the held row on the checkout if that is ever too long.
 */
export async function holdUnpaid(
  tx: Tx,
  session: CheckoutSession,
  wallet: string,
  signedUntil: bigint,
): Promise<boolean> {
  const unpaid = unpaidOf(tx, session, wallet);
  const nothingSent = and(
    isNull(subscriptions.lastChargeTxHash),
    or(isNotNull(subscriptions.onChainId), isNull(subscriptions.trialConversionSubmittedAt)),
  )!;
  // First the hold, then the look: what was sent before it is seen after it.
  await tx
    .update(subscriptions)
    // Never the same moment as the hold of a change, which is in whole seconds.
    .set({ chargeLeaseUntil: new Date(heldUntil(signedUntil).getTime() + 1) })
    .where(and(unpaid, nothingSent));
  const sent = await tx
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(and(unpaid, not(nothingSent)))
    .limit(1);
  return sent.length === 0;
}

/** When the new payment was not sent after all. */
export async function releaseOldCharge(change: PlannedChange, until: Date): Promise<void> {
  await db
    .update(subscriptions)
    .set({ chargeLeaseUntil: null })
    .where(and(eq(subscriptions.id, change.old.id), eq(subscriptions.chargeLeaseUntil, until)));
}
