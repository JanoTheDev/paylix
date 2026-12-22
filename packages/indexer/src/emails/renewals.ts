import { createDb } from "@paylix/db/client";
import { subscriptions } from "@paylix/db/schema";
import { and, eq, gt, gte, isNull, lte, or, sql } from "drizzle-orm";
import { config } from "../config";
import { enqueueSubscriptionEmail } from "./customer-emails";

const db = createDb(config.databaseUrl);
const DAY_MS = 86_400_000;

/** Reminds three days before a renewal. Plans shorter than four weeks would only annoy. */
export async function collectRenewalReminders(): Promise<void> {
  const now = Date.now();
  const isDue = and(
    eq(subscriptions.status, "active"),
    eq(subscriptions.cancelAtPeriodEnd, false),
    // Ends by itself and charges nobody.
    eq(subscriptions.isGift, false),
    isNull(subscriptions.cancelRequestedAt),
    gte(subscriptions.intervalSeconds, 28 * 86_400),
    gt(subscriptions.nextChargeDate, new Date(now)),
    lte(subscriptions.nextChargeDate, new Date(now + 3 * DAY_MS)),
    or(
      isNull(subscriptions.renewalReminderSentAt),
      sql`${subscriptions.renewalReminderSentAt} < ${subscriptions.nextChargeDate} - interval '4 days'`,
    ),
  );
  const rows = await db.select({ id: subscriptions.id }).from(subscriptions).where(isDue).limit(500);
  for (const { id } of rows) {
    await db.transaction(async (tx) => {
      const [row] = await tx
        .update(subscriptions)
        .set({ renewalReminderSentAt: new Date() })
        .where(and(eq(subscriptions.id, id), isDue))
        .returning({ id: subscriptions.id });
      if (row) await enqueueSubscriptionEmail({ kind: "renewal-reminder", subscriptionId: id }, tx);
    });
  }
}
