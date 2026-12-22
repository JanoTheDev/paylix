import type { Database } from "@paylix/db/client";
import { enqueueSubscriptionEmail } from "./customer-emails";

export type SendTrialEmailArgs =
  | { kind: "trial-started"; subscriptionId: string }
  | { kind: "trial-ending-soon"; subscriptionId: string }
  | { kind: "trial-converted"; subscriptionId: string; paymentId: string }
  | { kind: "trial-conversion-failed"; subscriptionId: string; reason: string };

/** Written to the outbox, at most once. Resolves when it is stored, not sent. */
export function sendTrialEmail(
  args: SendTrialEmailArgs,
  tx?: Pick<Database, "select" | "insert">,
): Promise<void> {
  return enqueueSubscriptionEmail(args, tx);
}
