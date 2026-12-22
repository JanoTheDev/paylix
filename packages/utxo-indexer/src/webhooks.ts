import type { Database } from "@paylix/db/client";
import { enqueueWebhook } from "@paylix/db/webhook-outbox";

/** Only writes the event. The EVM indexer checks the address, signs and sends. */
export function dispatchWebhooks(
  db: Database,
  organizationId: string,
  event: string,
  data: Record<string, unknown>,
  livemode: boolean,
): Promise<void> {
  return enqueueWebhook(db, { organizationId, livemode, event, data });
}
