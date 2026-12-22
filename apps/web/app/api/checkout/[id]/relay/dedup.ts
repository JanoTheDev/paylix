import { and, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { customers, subscriptions } from "@paylix/db/schema";
import { normalizeEmail } from "@/lib/email-normalize";
import { orgScope } from "@/lib/org-scope";

export async function checkExistingSubscription(args: {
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
  buyerEmail: string | null;
  intent: "trial" | "subscription";
  /** The transaction to read in, when the answer has to hold until its end. */
  reader?: Pick<typeof db, "select">;
}): Promise<{ exists: boolean }> {
  const {
    organizationId,
    livemode,
    productId,
    buyerWallet,
    customerIdentifier,
    buyerEmail,
    intent,
    reader = db,
  } = args;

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

  const conditions = [
    sql`lower(${subscriptions.subscriberAddress}) = lower(${buyerWallet})`,
  ];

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
      : // A past_due customer may buy again: it is how they fix it.
        inArray(subscriptions.status, ["trialing", "active", "paused"]);

  const existing = await reader
    .select({ id: subscriptions.id })
    .from(subscriptions)
    .where(
      and(
        orgScope(subscriptions, { organizationId, livemode }),
        eq(subscriptions.productId, productId),
        statusFilter,
        or(...conditions),
      ),
    )
    .limit(1);

  return { exists: existing.length > 0 };
}
