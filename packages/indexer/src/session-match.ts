import type { Database } from "@paylix/db/client";
import { checkoutSessions } from "@paylix/db/schema";
import { getToken, type NetworkKey, resolveTokenAddress } from "@paylix/config/networks";
import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import { keccak256, stringToBytes } from "viem";

/** What the checkout puts on chain as `customerId`, so a payment names its session. */
export function hashSessionId(sessionId: string): string {
  return keccak256(stringToBytes(sessionId)).toLowerCase();
}

const PAGE = 500;

/**
 * The session a payment names, in whatever state it is: money that arrives late
 * still belongs to its order.
 */
export async function findSessionId(
  db: Pick<Database, "select">,
  customerId: string,
  merchant: string,
): Promise<string | null> {
  const target = customerId.toLowerCase();
  const [hit] = await db
    .select({ id: checkoutSessions.id })
    .from(checkoutSessions)
    .where(eq(checkoutSessions.customerIdHash, target))
    .limit(1);
  if (hit) return hit.id;

  // Sessions from before the hash was stored: try each one of this merchant.
  let after: string | null = null;
  for (;;) {
    const rows: Array<{ id: string }> = await db
      .select({ id: checkoutSessions.id })
      .from(checkoutSessions)
      .where(
        and(
          isNull(checkoutSessions.customerIdHash),
          sql`lower(${checkoutSessions.merchantWallet}) = lower(${merchant})`,
          after ? gt(checkoutSessions.id, after) : undefined,
        ),
      )
      .orderBy(asc(checkoutSessions.id))
      .limit(PAGE);
    const found = rows.find((row) => hashSessionId(row.id) === target);
    if (found) return found.id;
    if (rows.length < PAGE) return null;
    after = rows[rows.length - 1].id;
  }
}

/** What a payment must look like to settle an order. */
export interface Expected {
  livemode: boolean;
  networkKey: string | null;
  tokenSymbol: string | null;
  merchant: string;
  /** Base units. */
  amount: bigint;
  /** Seconds between charges; null for a one-time payment. */
  interval: bigint | null;
}

export interface Paid {
  livemode: boolean;
  networkKey: string;
  token: string;
  merchant: string;
  amount: bigint;
  interval: bigint | null;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Anyone can call the contracts with any amount and somebody else's order id,
 * so the id alone proves nothing. Says what is wrong, or null.
 */
export function mismatch(expected: Expected, paid: Paid): string | null {
  if (paid.livemode !== expected.livemode) {
    return paid.livemode ? "Live money for a test order" : "Test money for a live order";
  }
  if (!expected.networkKey || !expected.tokenSymbol) {
    return "The order had no currency yet";
  }
  if (paid.networkKey !== expected.networkKey) {
    return `Paid on ${paid.networkKey}, the order is on ${expected.networkKey}`;
  }
  const token = getToken(expected.networkKey as NetworkKey, expected.tokenSymbol);
  if (!same(paid.token, resolveTokenAddress(token))) {
    return `Paid with token ${paid.token}, the order asks for ${expected.tokenSymbol}`;
  }
  if (!same(paid.merchant, expected.merchant)) {
    return `Paid to ${paid.merchant}, the order asks for ${expected.merchant}`;
  }
  if ((paid.interval === null) !== (expected.interval === null)) {
    return paid.interval === null
      ? "A one-time payment for a subscription"
      : "A subscription for a one-time order";
  }
  if (paid.interval !== expected.interval) {
    return `Charged every ${paid.interval} seconds, the order says ${expected.interval}`;
  }
  if (paid.amount !== expected.amount) {
    return `Paid ${paid.amount} base units, the order asks for ${expected.amount}`;
  }
  return null;
}

/**
 * What a new subscription costs. The contract stores the full price and takes a
 * "once" or "repeating" coupon off the first charges; the session's amount is
 * the first charge. The same rule as `subscriptionTerms` in
 * apps/web/lib/typed-data.ts, which makes the buyer sign it.
 */
export function subscriptionPrice(
  session: {
    amount: bigint;
    subtotalAmount: bigint | null;
    taxAmount: bigint | null;
    taxRateBps: number | null;
  },
  couponDuration: string | undefined,
): { full: bigint; fullTax: bigint; first: bigint } {
  const first = session.amount;
  if (!couponDuration || couponDuration === "forever" || session.subtotalAmount === null) {
    return { full: first, fullTax: session.taxAmount ?? 0n, first };
  }
  const fullTax = (session.subtotalAmount * BigInt(session.taxRateBps ?? 0)) / 10_000n;
  return { full: session.subtotalAmount + fullTax, fullTax, first };
}
