import { webhookDeliveries } from "@paylix/db/schema";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db";

// One attempt takes at most 10 s, and the sender looks every second.
const WAIT_MS = 12_000;
const POLL_MS = 250;

export interface DeliveryResult {
  deliveryId: string;
  /** `pending`: not sent yet, for example because the indexer is not running. */
  status: "delivered" | "failed" | "pending";
  httpStatus: number | null;
  error?: string;
}

/** Writes one delivery and waits for the first attempt, for tests and replays. */
export async function sendAndWait(
  delivery: Pick<
    typeof webhookDeliveries.$inferInsert,
    "webhookId" | "eventId" | "event" | "payload" | "livemode"
  >,
): Promise<DeliveryResult> {
  const [{ id }] = await db
    .insert(webhookDeliveries)
    .values(delivery)
    .returning({ id: webhookDeliveries.id });

  const deadline = Date.now() + WAIT_MS;
  while (Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    const [row] = await db
      .select({
        status: webhookDeliveries.status,
        httpStatus: webhookDeliveries.httpStatus,
        lastError: webhookDeliveries.lastError,
      })
      .from(webhookDeliveries)
      .where(eq(webhookDeliveries.id, id));
    // Gone: the endpoint was deleted in the meantime.
    if (!row) break;
    if (row.status !== "pending") {
      return {
        deliveryId: id,
        status: row.status,
        httpStatus: row.httpStatus,
        ...(row.lastError ? { error: row.lastError } : {}),
      };
    }
  }
  return {
    deliveryId: id,
    status: "pending",
    httpStatus: null,
    error: "not_sent_yet",
  };
}
