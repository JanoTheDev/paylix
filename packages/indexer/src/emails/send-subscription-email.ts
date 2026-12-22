import type { Database } from "@paylix/db/client";
import { enqueueSubscriptionEmail } from "./customer-emails";

export type SendSubscriptionEmailArgs =
  | { kind: "subscription-created"; subscriptionId: string }
  | { kind: "subscription-cancelled"; subscriptionId: string }
  | { kind: "payment-receipt"; subscriptionId: string; paymentId?: string }
  | { kind: "past-due-reminder"; subscriptionId: string };

/** Written to the outbox, at most once. Resolves when it is stored, not sent. */
export function sendSubscriptionEmail(
  args: SendSubscriptionEmailArgs,
  tx?: Pick<Database, "select" | "insert">,
): Promise<void> {
  return enqueueSubscriptionEmail(args, tx);
}
