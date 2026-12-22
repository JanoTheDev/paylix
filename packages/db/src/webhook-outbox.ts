import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import { webhookDeliveries, webhooks } from "./schema";

export interface WebhookEnvelope {
  /** The same on every retry and replay, and for every endpoint of the team. */
  id: string;
  event: string;
  livemode: boolean;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface WebhookEventInput {
  organizationId: string;
  livemode: boolean;
  event: string;
  data: Record<string, unknown>;
}

export function buildEnvelope(
  input: Pick<WebhookEventInput, "event" | "livemode" | "data">,
): WebhookEnvelope {
  return {
    id: randomUUID(),
    event: input.event,
    livemode: input.livemode,
    timestamp: new Date().toISOString(),
    // JSON has no bigint, and a throw here would undo the caller's payment.
    data: JSON.parse(
      JSON.stringify(input.data, (_key, value) =>
        typeof value === "bigint" ? value.toString() : value,
      ),
    ),
  };
}

/**
 * Writes one due delivery per matching endpoint. Pass the transaction that
 * makes the change, so the event exists exactly when the change does. The
 * indexer sends it.
 */
export async function enqueueWebhook(
  tx: Pick<Database, "select" | "insert">,
  input: WebhookEventInput,
): Promise<void> {
  const endpoints = await tx
    .select({ id: webhooks.id })
    .from(webhooks)
    .where(
      and(
        eq(webhooks.organizationId, input.organizationId),
        eq(webhooks.livemode, input.livemode),
        eq(webhooks.isActive, true),
        sql`${input.event} = any(${webhooks.events})`,
      ),
    )
    // One deleted in between would break the insert, and with it the caller's change.
    .for("key share");
  if (endpoints.length === 0) return;

  const payload = buildEnvelope(input);
  await tx.insert(webhookDeliveries).values(
    endpoints.map((endpoint) => ({
      webhookId: endpoint.id,
      eventId: payload.id,
      event: input.event,
      livemode: input.livemode,
      payload,
    })),
  );
}
