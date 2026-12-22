import type { Database } from "@paylix/db/client";
import { customers, type Subscription } from "@paylix/db/schema";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";
import { eq } from "drizzle-orm";

/** Tells the merchant. Pass the transaction that makes the change. */
export async function emitSubscriptionEvent(
  tx: Pick<Database, "select" | "insert">,
  sub: Subscription,
  event: string,
  data: Record<string, unknown>,
): Promise<void> {
  const [customer] = await tx
    .select({ customerId: customers.customerId })
    .from(customers)
    .where(eq(customers.id, sub.customerId));
  await enqueueWebhook(tx, {
    organizationId: sub.organizationId,
    livemode: sub.livemode,
    event,
    data: {
      subscriptionId: sub.id,
      onChainId: sub.onChainId,
      productId: sub.productId,
      customerId: customer?.customerId ?? null,
      subscriberAddress: sub.subscriberAddress,
      metadata: sub.metadata ?? {},
      ...data,
    },
  });
}
