import { customers, products, subscriptions } from "@paylix/db/schema";
import { eq, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";

/** Subscriptions as the API shows them. Never the whole row: it holds signatures. */
export function selectSubscriptions(where: SQL | undefined) {
  return db
    .select({
      id: subscriptions.id,
      status: subscriptions.status,
      subscriberAddress: subscriptions.subscriberAddress,
      networkKey: subscriptions.networkKey,
      tokenSymbol: subscriptions.tokenSymbol,
      onChainId: subscriptions.onChainId,
      intervalSeconds: subscriptions.intervalSeconds,
      nextChargeDate: subscriptions.nextChargeDate,
      trialEndsAt: subscriptions.trialEndsAt,
      pausedAt: subscriptions.pausedAt,
      productId: subscriptions.productId,
      productName: products.name,
      metadata: subscriptions.metadata,
      livemode: subscriptions.livemode,
      createdAt: subscriptions.createdAt,
      customer: {
        id: customers.customerId,
        email: customers.email,
        firstName: customers.firstName,
        lastName: customers.lastName,
        walletAddress: customers.walletAddress,
      },
    })
    .from(subscriptions)
    .innerJoin(customers, eq(subscriptions.customerId, customers.id))
    .innerJoin(products, eq(subscriptions.productId, products.id))
    .where(where);
}
