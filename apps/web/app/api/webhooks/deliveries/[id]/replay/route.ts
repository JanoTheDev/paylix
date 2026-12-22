import { webhookDeliveries, webhooks } from "@paylix/db/schema";
import { and, eq } from "drizzle-orm";
import { NextResponse } from "next/server";
import { apiError } from "@/lib/api-error";
import { db } from "@/lib/db";
import { withIdempotency } from "@/lib/idempotency";
import { orgScope } from "@/lib/org-scope";
import { checkRateLimitAsync } from "@/lib/rate-limit";
import { resolveCaller } from "@/lib/require-active-org";
import { sendAndWait } from "@/lib/webhook-dispatch";
import { isUuid } from "../../../../_shared/pagination";

/**
 * Sends a past delivery again, with the same event id, as a new delivery.
 * Answers 200 with what the endpoint did.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const ctx = await resolveCaller({ allowKey: true });
  if (!ctx.ok) return ctx.response;
  const { id } = await params;
  if (!isUuid(id)) return apiError("not_found", "Delivery not found", 404);

  return withIdempotency(request, ctx, async () => {
    const [row] = await db
      .select({
        webhookId: webhooks.id,
        isActive: webhooks.isActive,
        eventId: webhookDeliveries.eventId,
        event: webhookDeliveries.event,
        payload: webhookDeliveries.payload,
        livemode: webhookDeliveries.livemode,
      })
      .from(webhookDeliveries)
      .innerJoin(webhooks, eq(webhooks.id, webhookDeliveries.webhookId))
      .where(and(eq(webhookDeliveries.id, id), orgScope(webhooks, ctx)))
      .limit(1);
    if (!row) return apiError("not_found", "Delivery not found", 404);
    const { isActive, ...delivery } = row;
    if (!isActive) return apiError("webhook_inactive", "Switch this webhook on first", 409);

    const rl = await checkRateLimitAsync(`webhook-replay:${row.webhookId}`, 10, 60_000);
    if (!rl.ok) {
      return apiError(
        "rate_limited",
        `Replay rate limit reached. Retry in ${Math.ceil((rl.retryAfterMs ?? 0) / 1000)}s`,
        429,
      );
    }
    return NextResponse.json(await sendAndWait(delivery));
  });
}
