import { and, eq, inArray, isNull, like, ne, not, or, type SQL, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { isPublicCheckout } from "@paylix/db/public-checkout";
import {
  type CheckoutSession,
  checkoutSessions,
  customers,
  subscriptions,
} from "@paylix/db/schema";
import { decodeFunctionData, type Hex, parseTransaction } from "viem";
import { SUBSCRIPTION_MANAGER_ABI } from "@/lib/contracts";
import { normalizeEmail } from "@/lib/email-normalize";
import { orgScope } from "@/lib/org-scope";
import { settleRelay } from "@/lib/relayer";
import { findChangesBeingPaid, startedByAnybody } from "@/lib/subscription-change";
import { RelayError } from "./errors";

interface PlanBuyer {
  organizationId: string;
  /**
   * Mode the calling session runs in. Without it the "one trial per product
   * per identity, ever" rule conflated test and live: a merchant testing
   * their own trial flow permanently burned that wallet/email for live mode.
   */
  livemode: boolean;
  productId: string;
  buyerWallet: string;
  customerIdentifier: string | null;
  /**
   * The merchant's own checkout names the customer. Then one wallet may pay for
   * several, and it counts only for what is this customer's as well.
   */
  namedByMerchant?: boolean;
}

type Reader = Pick<typeof db, "select">;

/** The checkouts with a payment for this plan that was sent and not recorded yet. */
const sentFor = (
  reader: Reader,
  plan: Pick<PlanBuyer, "organizationId" | "livemode" | "productId">,
) =>
  reader
    .select({
      id: checkoutSessions.id,
      raw: checkoutSessions.relayRawTx,
      customerId: checkoutSessions.customerId,
      paymentLinkId: checkoutSessions.paymentLinkId,
      paymentRequestId: checkoutSessions.paymentRequestId,
      restartedFrom: checkoutSessions.restartedFrom,
    })
    .from(checkoutSessions)
    .where(
      and(
        orgScope(checkoutSessions, plan),
        eq(checkoutSessions.productId, plan.productId),
        eq(checkoutSessions.type, "subscription"),
        eq(checkoutSessions.status, "relaying"),
      ),
    );

/** Those of this buyer. */
async function findBeingPaid(reader: Reader, buyer: PlanBuyer): Promise<string[]> {
  return (await sentFor(reader, buyer))
    .filter(
      (checkout) =>
        (buyerOf(checkout.raw) === buyer.buyerWallet.toLowerCase() &&
          (!buyer.namedByMerchant || checkout.customerId === buyer.customerIdentifier)) ||
        // Who opens a public checkout in somebody's name is not them.
        (buyer.customerIdentifier !== null &&
          checkout.customerId === buyer.customerIdentifier &&
          !isPublicCheckout(checkout)),
    )
    .map(({ id }) => id);
}

/**
 * The checkouts with a payment on its way that ends the same old subscription as
 * this one: a change of it or, next to a change, a new purchase of its plan.
 */
export async function findPaymentsForOld(
  reader: Reader,
  session: CheckoutSession,
  wallet: string,
): Promise<string[]> {
  const changes = await findChangesBeingPaid(reader, session, wallet);
  if (!session.replacesSubscriptionId) return changes;
  const [old] = await reader
    .select({
      productId: subscriptions.productId,
      wallet: subscriptions.subscriberAddress,
      customerId: customers.customerId,
      customerWallet: customers.walletAddress,
    })
    .from(subscriptions)
    .innerJoin(customers, eq(subscriptions.customerId, customers.id))
    .where(eq(subscriptions.id, session.replacesSubscriptionId));
  if (!old) return changes;
  // Its own wallets, not `wallet`: a change may be signed by a new one.
  const wallets = [old.wallet, old.customerWallet].map((w) => w?.toLowerCase());
  const purchases = (await sentFor(reader, { ...session, productId: old.productId })).filter(
    (checkout) =>
      checkout.customerId && !isPublicCheckout(checkout)
        ? checkout.customerId === old.customerId
        : wallets.includes(buyerOf(checkout.raw) ?? "unknown"),
  );
  return [...changes, ...purchases.map(({ id }) => id)];
}

/**
 * Looks up what became of this buyer's earlier payments for the plan. One that
 * failed is freed, so it no longer stands in the way of the next. Asks the
 * network, so never call it inside a transaction.
 */
export async function settleEarlierPayments(
  buyer: PlanBuyer,
  /** The checkout being paid: one that failed can still hold what this one ends. */
  session?: CheckoutSession,
): Promise<void> {
  const [samePlan, sameOld] = await Promise.all([
    findBeingPaid(db, buyer),
    session ? findPaymentsForOld(db, session, buyer.buyerWallet) : [],
  ]);
  await Promise.all([...new Set([...samePlan, ...sameOld])].map((id) => settleRelay(id)));
}

/** Other checkouts this wallet is paying in the same token, sent and not recorded yet. */
const beingPaidBy = (reader: Reader, session: CheckoutSession, wallet: string) =>
  reader
    .select({ id: checkoutSessions.id, amount: checkoutSessions.amount })
    .from(checkoutSessions)
    .where(
      and(
        eq(checkoutSessions.status, "relaying"),
        ne(checkoutSessions.id, session.id),
        eq(checkoutSessions.livemode, session.livemode),
        eq(checkoutSessions.networkKey, session.networkKey as string),
        eq(checkoutSessions.tokenSymbol, session.tokenSymbol as string),
        // The signed call names the payer.
        like(checkoutSessions.relayRawTx, `%${wallet.slice(2).toLowerCase()}%`),
      ),
    );

const lacksFunds = (session: CheckoutSession, others: { amount: bigint }[], balance: bigint) =>
  others.length > 0 &&
  others.reduce((sum, { amount }) => sum + amount, session.amount) > balance;

/** Frees those that failed when the wallet does not hold enough for all. Asks the network. */
export async function settleOtherPayments(
  session: CheckoutSession,
  wallet: string,
  balance: bigint,
): Promise<void> {
  const others = await beingPaidBy(db, session, wallet);
  if (lacksFunds(session, others, balance)) {
    await Promise.all(others.map(({ id }) => settleRelay(id)));
  }
}

/**
 * Each payment alone looks fine to the network until another one has emptied
 * the wallet. The operator would pay for all that fail, and the shop's gas for
 * the day would be gone. Call it while holding the relayer's nonce: payments
 * are sent one after another there, so none can be missed.
 */
export async function requireFunds(
  tx: Reader,
  session: CheckoutSession,
  wallet: string,
  balance: bigint,
): Promise<void> {
  if (!lacksFunds(session, await beingPaidBy(tx, session, wallet), balance)) return;
  throw new RelayError(
    "insufficient_balance",
    "Another payment from this wallet is still on its way, and there is not enough for both. Nothing was charged. Try again in a minute.",
    409,
  );
}

/** Whether this buyer has the plan, or a payment for it on its way. */
export async function checkExistingSubscription(
  args: PlanBuyer & {
    buyerEmail: string | null;
    intent: "trial" | "subscription";
    /** The subscription that this one takes over from. */
    replaces?: string | null;
    /** The transaction to read in, when the answer has to hold until its end. */
    reader?: Reader;
  },
): Promise<{ exists: boolean; beingPaid?: true }> {
  const {
    organizationId,
    livemode,
    productId,
    buyerWallet,
    customerIdentifier,
    buyerEmail,
    intent,
    replaces,
    namedByMerchant = false,
    reader = db,
  } = args;

  // Before the subscriptions: a payment that is recorded in between moves from
  // here to there, and must be seen in one of them.
  if ((await findBeingPaid(reader, args)).length > 0) return { exists: true, beingPaid: true };

  const normalizedBuyerEmail = buyerEmail ? normalizeEmail(buyerEmail) : null;

  let matchedCustomer: { id: string; email: string | null } | null = null;
  if (customerIdentifier) {
    const [c] = await reader
      .select({ id: customers.id, email: customers.email })
      .from(customers)
      .where(
        and(
          eq(customers.organizationId, organizationId),
          eq(customers.customerId, customerIdentifier),
          eq(customers.livemode, livemode),
        ),
      )
      .limit(1);
    matchedCustomer = c ?? null;
  }
  // A customer the merchant has not sent before has nothing yet.
  if (namedByMerchant && !matchedCustomer) return { exists: false };

  const conditions: SQL[] = [];

  if (matchedCustomer) {
    conditions.push(eq(subscriptions.customerId, matchedCustomer.id));
  }

  if (matchedCustomer?.email) {
    conditions.push(sql`${subscriptions.customerId} IN (
      SELECT ${customers.id} FROM ${customers}
      WHERE ${customers.organizationId} = ${organizationId}
        AND lower(${customers.email}) = lower(${matchedCustomer.email})
    )`);
  }

  if (normalizedBuyerEmail) {
    conditions.push(sql`${subscriptions.customerId} IN (
      SELECT ${customers.id} FROM ${customers}
      WHERE ${customers.organizationId} = ${organizationId}
        AND lower(${customers.email}) = ${normalizedBuyerEmail}
    )`);
  }

  const statusFilter =
    intent === "trial"
      ? or(
          eq(subscriptions.status, "trialing"),
          eq(subscriptions.status, "active"),
          eq(subscriptions.status, "past_due"),
          eq(subscriptions.status, "paused"),
          eq(subscriptions.status, "cancelled"),
          eq(subscriptions.status, "trial_conversion_failed"),
          eq(subscriptions.status, "expired"),
        )
      : and(
          // A past_due customer may buy again: it is how they fix it. One who
          // changes another plan to this one would be charged for both.
          inArray(subscriptions.status, [
            "trialing",
            "active",
            "paused",
            ...(replaces ? (["past_due", "trial_conversion_failed"] as const) : []),
          ]),
          // Nothing is charged for it any more.
          isNull(subscriptions.cancelRequestedAt),
          replaces ? ne(subscriptions.id, replaces) : undefined,
        );

  const existing = await reader
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        orgScope(subscriptions, { organizationId, livemode }),
        eq(subscriptions.productId, productId),
        statusFilter,
        or(
          and(
            sql`lower(${subscriptions.subscriberAddress}) = lower(${buyerWallet})`,
            namedByMerchant && matchedCustomer
              ? eq(subscriptions.customerId, matchedCustomer.id)
              : undefined,
          ),
          conditions.length > 0 ? and(or(...conditions), not(startedByAnybody)) : undefined,
        ),
      ),
    )
    .limit(1);

  return { exists: existing.length > 0 };
}

/** The wallet that pays in a stored transaction. */
function buyerOf(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const { data } = parseTransaction(raw as Hex);
    const { args } = decodeFunctionData({ abi: SUBSCRIPTION_MANAGER_ABI, data: data! });
    return (args![0] as { buyer: Hex }).buyer.toLowerCase();
  } catch {
    // Signed by an older release: it cannot be told whose it is.
    return null;
  }
}
