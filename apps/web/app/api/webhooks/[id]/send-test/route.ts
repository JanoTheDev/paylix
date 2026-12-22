import { randomBytes, randomUUID } from "node:crypto";
import { WEBHOOK_EVENTS } from "@paylix/config/api-contract";
import { webhooks } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { sendTestWebhookSchema } from "@/lib/api-schemas/webhooks";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { resolveCaller } from "@/lib/require-active-org";
import { sendAndWait } from "@/lib/webhook-dispatch";
import { parseJsonBody, parseWith } from "../../../_shared/http";
import { isUuid } from "../../../_shared/pagination";

/** Sends an example event. Answers 200 with what the endpoint did. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await resolveCaller({ allowKey: true });
  if (!ctx.ok) return ctx.response;
  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Webhook not found", 404);

  return withIdempotency(request, ctx, async (rawBody) => {
    const body = parseJsonBody(rawBody);
    if (!body.ok) return body.response;
    const parsed = parseWith(sendTestWebhookSchema, body.data);
    if (!parsed.ok) return parsed.response;
    const { event } = parsed.data;

    const rl = await checkRateLimitAsync(`webhook-test:${ctx.organizationId}`, 20, 60_000);
    if (!rl.ok) {
      return apiError(
        "rate_limited",
        `Test event rate limit reached. Retry in ${Math.ceil((rl.retryAfterMs ?? 0) / 1000)}s`,
        429,
      );
    }

    const [webhook] = await db
      .select({ id: webhooks.id, events: webhooks.events, isActive: webhooks.isActive })
      .from(webhooks)
      .where(and(eq(webhooks.id, id), orgScope(webhooks, ctx)))
      .limit(1);
    if (!webhook) return apiError("not_found", "Webhook not found", 404);
    if (!webhook.events.includes(event)) {
      return apiError(
        "event_not_subscribed",
        `This webhook is not subscribed to ${event}`,
        409,
      );
    }
    if (!webhook.isActive) {
      return apiError("webhook_inactive", "Switch this webhook on first", 409);
    }

    const deliveryEventId = randomUUID();
    // Marks it as a test: the sender does not repeat it when it fails.
    const eventId = `evt_test_${randomBytes(8).toString("hex")}`;
    const result = await sendAndWait({
      webhookId: webhook.id,
      eventId: deliveryEventId,
      event,
      livemode: ctx.livemode,
      payload: {
        id: deliveryEventId,
        event,
        // Also for a live endpoint, so a receiver never acts on it.
        livemode: false,
        timestamp: new Date().toISOString(),
        event_id: eventId,
        data: WEBHOOK_EVENTS[event].data,
      },
    });
    return NextResponse.json({ ...result, eventId });
  });
}
